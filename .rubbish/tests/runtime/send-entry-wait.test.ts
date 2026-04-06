import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { freezeCurrentCompactionBatch } from "../../src/marks/batch-freeze.js";
import {
  acquireSessionFileLock,
  releaseSessionFileLock,
  settleSessionFileLock,
} from "../../src/runtime/file-lock.js";
import {
  ActiveCompactionLockError,
  guardToolExecutionDuringLock,
  waitForOrdinaryChatGateIfNeeded,
} from "../../src/runtime/send-entry-gate.js";
import {
  createSqliteSessionStateStore,
  type SqliteSessionStateStore,
} from "../../src/state/store.js";
import type {
  TransformEnvelope,
  TransformMessage,
  TransformPart,
} from "../../src/seams/noop-observation.js";
import { appendReplayFirstCompressionMark } from "../cutover/cutover-test-helpers.js";

test("ordinary chat waits at send-entry while unrelated tools still run and resumes when the active batch succeeds", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store, transcript }) => {
      await appendReplayMarks(pluginDirectory, store, transcript, [
        { messageID: "assistant-mark-call-1", created: 3, mode: "compact", hostMessageID: "src-1" },
        { messageID: "assistant-mark-call-2", created: 4, mode: "compact", hostMessageID: "src-2" },
      ]);
      const frozen = await freezeCurrentCompactionBatch({
        store,
        lockDirectory,
        sessionID: store.sessionID,
        batchID: "batch-success",
      });
      assert.equal(frozen.started, true);
      if (!frozen.started) {
        assert.fail("expected the compaction batch to start");
      }

      store.updateCompactionBatchStatus({
        batchID: frozen.persistedBatch.batchID,
        status: "running",
      });

      let settled = false;
      const waitPromise = waitForOrdinaryChatGateIfNeeded({
        pluginDirectory,
        sessionID: store.sessionID,
        pollIntervalMs: 1,
      }).finally(() => {
        settled = true;
      });

      await delay(5);
      assert.equal(settled, false);

      await guardToolExecutionDuringLock({
        pluginDirectory,
        sessionID: store.sessionID,
        toolName: "read",
        markToolNames: ["compression_mark"],
        blockedInternalToolNames: ["compression_run_internal"],
      });

      const release = delay(10).then(async () => {
        store.updateCompactionBatchStatus({
          batchID: frozen.persistedBatch.batchID,
          status: "succeeded",
        });
        await settleSessionFileLock({
          lockDirectory,
          sessionID: store.sessionID,
          status: "succeeded",
        });
        await releaseSessionFileLock({
          lockDirectory,
          sessionID: store.sessionID,
        });
      });

      const outcome = await waitPromise;
      await release;

      assert.equal(outcome?.outcome, "succeeded");
      assert.ok(
        outcome?.source === "compaction-batch" || outcome?.source === "lock-file",
      );
    },
  );
});

test("ordinary chat stops waiting once the active batch reaches terminal failure", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store, transcript }) => {
      await appendReplayMarks(pluginDirectory, store, transcript, [
        { messageID: "assistant-mark-call-1", created: 3, mode: "compact", hostMessageID: "src-1" },
      ]);
      const frozen = await freezeCurrentCompactionBatch({
        store,
        lockDirectory,
        sessionID: store.sessionID,
        batchID: "batch-failure",
      });
      assert.equal(frozen.started, true);
      if (!frozen.started) {
        assert.fail("expected the compaction batch to start");
      }

      store.updateCompactionBatchStatus({
        batchID: frozen.persistedBatch.batchID,
        status: "running",
      });

      const release = delay(10).then(async () => {
        store.updateCompactionBatchStatus({
          batchID: frozen.persistedBatch.batchID,
          status: "failed",
        });
        await settleSessionFileLock({
          lockDirectory,
          sessionID: store.sessionID,
          status: "failed",
        });
        await releaseSessionFileLock({
          lockDirectory,
          sessionID: store.sessionID,
        });
      });

      const outcome = await waitForOrdinaryChatGateIfNeeded({
        pluginDirectory,
        sessionID: store.sessionID,
        pollIntervalMs: 1,
      });
      await release;

      assert.equal(outcome?.outcome, "failed");
      assert.ok(
        outcome?.source === "compaction-batch" || outcome?.source === "lock-file",
      );
    },
  );
});

test("ordinary chat treats an unlocked but still-running batch as a manual clear instead of a synthetic success", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store, transcript }) => {
      await appendReplayMarks(pluginDirectory, store, transcript, [
        { messageID: "assistant-mark-call-1", created: 3, mode: "compact", hostMessageID: "src-1" },
      ]);
      const frozen = await freezeCurrentCompactionBatch({
        store,
        lockDirectory,
        sessionID: store.sessionID,
        batchID: "batch-manual-clear",
      });
      assert.equal(frozen.started, true);
      if (!frozen.started) {
        assert.fail("expected the compaction batch to start");
      }

      store.updateCompactionBatchStatus({
        batchID: frozen.persistedBatch.batchID,
        status: "running",
      });

      const clear = delay(10).then(async () => {
        await releaseSessionFileLock({
          lockDirectory,
          sessionID: store.sessionID,
        });
      });

      const outcome = await waitForOrdinaryChatGateIfNeeded({
        pluginDirectory,
        sessionID: store.sessionID,
        pollIntervalMs: 1,
      });
      await clear;

      assert.equal(outcome?.outcome, "manually-cleared");
      if (outcome?.outcome === "manually-cleared") {
        assert.equal(outcome.batchStatus, "running");
        assert.equal(outcome.lastObservedLock.status, "running");
      }
    },
  );
});

test("ordinary chat stops waiting when the live lock ages past the configured timeout", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store }) => {
      await acquireSessionFileLock({
        lockDirectory,
        sessionID: store.sessionID,
        startedAtMs: 0,
        now: () => 0,
      });

      const outcome = await waitForOrdinaryChatGateIfNeeded({
        pluginDirectory,
        sessionID: store.sessionID,
        now: () => 250,
        timeoutMs: 100,
        pollIntervalMs: 0,
        sleep: async () => {},
      });

      assert.deepEqual(outcome, {
        outcome: "timed-out",
        source: "lock-file",
      });
    },
  );
});

test("ordinary chat returns immediately from persisted failed lock state without entering a wait loop", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store }) => {
      await acquireSessionFileLock({
        lockDirectory,
        sessionID: store.sessionID,
      });
      await settleSessionFileLock({
        lockDirectory,
        sessionID: store.sessionID,
        status: "failed",
        note: "terminal failure persisted before clear",
      });

      const outcome = await waitForOrdinaryChatGateIfNeeded({
        pluginDirectory,
        sessionID: store.sessionID,
        pollIntervalMs: 0,
        sleep: async () => {},
      });

      assert.deepEqual(outcome, {
        outcome: "failed",
        source: "lock-file",
      });

      await releaseSessionFileLock({
        lockDirectory,
        sessionID: store.sessionID,
      });
    },
  );
});

test("compression_mark remains allowed during lock while blocked internal execution stays out and late replayable mark ids do not mutate the frozen batch", async () => {
  await withTempEnvironment(
    async ({ pluginDirectory, lockDirectory, store, transcript }) => {
      const marks = await appendReplayMarks(pluginDirectory, store, transcript, [
        { messageID: "assistant-mark-call-1", created: 3, mode: "compact", hostMessageID: "src-1" },
        { messageID: "assistant-mark-call-2", created: 4, mode: "compact", hostMessageID: "src-2" },
      ]);
      const frozen = await freezeCurrentCompactionBatch({
        store,
        lockDirectory,
        sessionID: store.sessionID,
        batchID: "batch-mark-bypass",
      });
      assert.equal(frozen.started, true);
      if (!frozen.started) {
        assert.fail("expected the compaction batch to start");
      }

      store.updateCompactionBatchStatus({
        batchID: frozen.persistedBatch.batchID,
        status: "running",
      });

      await guardToolExecutionDuringLock({
        pluginDirectory,
        sessionID: store.sessionID,
        toolName: "compression_mark",
        markToolNames: ["compression_mark"],
        blockedInternalToolNames: ["compression_run_internal"],
      });

      await assert.rejects(
        () =>
          guardToolExecutionDuringLock({
            pluginDirectory,
            sessionID: store.sessionID,
            toolName: "compression_run_internal",
            markToolNames: ["compression_mark"],
            blockedInternalToolNames: ["compression_run_internal"],
          }),
        (error: unknown) =>
          error instanceof ActiveCompactionLockError &&
          error.toolName === "compression_run_internal",
      );

      await appendReplayMarks(
        pluginDirectory,
        store,
        marks[marks.length - 1]!.transcriptAfterCall,
        [
          {
            messageID: "assistant-mark-call-3",
            created: 5,
            mode: "compact",
            hostMessageID: "src-1",
          },
        ],
      );

      assert.deepEqual(
        store
          .listCompactionBatchMarks(frozen.persistedBatch.batchID)
          .map((member) => member.markID),
        marks.map((mark) => mark.markID),
      );

      await releaseSessionFileLock({
        lockDirectory,
        sessionID: store.sessionID,
      });
    },
  );
});

async function appendReplayMarks(
  pluginDirectory: string,
  store: SqliteSessionStateStore,
  transcript: readonly TransformEnvelope[],
  markInputs: readonly {
    messageID: string;
    created: number;
    mode: "compact" | "delete";
    hostMessageID: string;
  }[],
) {
  const results = [];
  let currentTranscript = transcript;
  for (const input of markInputs) {
    const result = await appendReplayFirstCompressionMark({
      pluginDirectory,
      store,
      sessionID: store.sessionID,
      transcript: currentTranscript,
      messageID: input.messageID,
      messageCreatedAtMs: input.created,
      mode: input.mode,
      startHostMessageID: input.hostMessageID,
    });
    results.push(result);
    currentTranscript = result.transcriptAfterCall;
  }

  return results;
}

async function withTempEnvironment(
  run: (context: {
    pluginDirectory: string;
    lockDirectory: string;
    store: SqliteSessionStateStore;
    transcript: readonly TransformEnvelope[];
  }) => Promise<void>,
): Promise<void> {
  const pluginDirectory = await mkdtemp(
    join(tmpdir(), "opencode-context-compression-send-entry-"),
  );
  const lockDirectory = join(pluginDirectory, "locks");
  const store = createSqliteSessionStateStore({
    pluginDirectory,
    sessionID: "test-session",
  });
  const transcript = [
    createEnvelope(
      createMessage({ id: "src-1", role: "assistant", created: 1 }),
      [createTextPart("src-1", "alpha")],
    ),
    createEnvelope(
      createMessage({ id: "src-2", role: "tool", created: 2 }),
      [createTextPart("src-2", "beta")],
    ),
  ] as const;

  try {
    await run({ pluginDirectory, lockDirectory, store, transcript });
  } finally {
    store.close();
    await rm(pluginDirectory, { recursive: true, force: true });
  }
}

function createEnvelope(
  info: TransformMessage,
  parts: TransformPart[],
): TransformEnvelope {
  return { info, parts };
}

function createMessage(input: {
  readonly id: string;
  readonly role: string;
  readonly created: number;
}): TransformMessage {
  return {
    id: input.id,
    sessionID: "test-session",
    role: input.role,
    agent: "main",
    model: {
      providerID: "provider-1",
      modelID: "gpt-5",
    },
    time: { created: input.created },
  } as TransformMessage;
}

function createTextPart(messageID: string, text: string): TransformPart {
  return {
    id: `${messageID}:part`,
    sessionID: "test-session",
    messageID,
    type: "text",
    text,
  } as TransformPart;
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
