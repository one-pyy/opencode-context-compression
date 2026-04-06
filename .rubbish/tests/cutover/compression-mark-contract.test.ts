import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { computeVisibleChecksum } from "../../src/identity/visible-sequence.js";
import { buildProjectedMessages } from "../../src/projection/projection-builder.js";
import { materializeProjectedMessages } from "../../src/projection/messages-transform.js";
import { freezeCurrentCompactionBatch } from "../../src/marks/batch-freeze.js";
import { releaseSessionFileLock } from "../../src/runtime/file-lock.js";
import { createSqliteSessionStateStore } from "../../src/state/store.js";
import type {
  TransformEnvelope,
  TransformMessage,
  TransformPart,
} from "../../src/seams/noop-observation.js";
import {
  appendReplayFirstCompressionMark,
  createCompressionMarkToolForTest,
  readInstalledPluginTypes,
  readCompressionMarkToolFromHooks,
  withLoadedPluginHooks,
} from "./cutover-test-helpers.js";

test("plugin entrypoint exposes repo-local compression_mark through Hooks.tool", async () => {
  const installedPluginTypes = await readInstalledPluginTypes();
  assert.match(
    installedPluginTypes,
    /tool\?:\s*\{\s*\[key: string\]: ToolDefinition;/u,
    "expected installed @opencode-ai/plugin types to expose Hooks.tool before auditing the cutover contract",
  );

  await withLoadedPluginHooks(async ({ hooks }) => {
    const hookKeys = Object.keys(hooks).sort();
    const toolRegistry = (
      hooks as {
        tool?: Record<
          string,
          { execute(args: unknown, context: unknown): Promise<string> }
        >;
      }
    ).tool;
    const toolKeys =
      toolRegistry && typeof toolRegistry === "object"
        ? Object.keys(toolRegistry).sort()
        : [];

    if (
      !toolRegistry ||
      typeof toolRegistry !== "object" ||
      !("compression_mark" in toolRegistry)
    ) {
      assert.fail(
        [
          "Cutover gap: plugin entrypoint must expose a repo-local public `compression_mark` tool via `Hooks.tool`.",
          "The installed @opencode-ai/plugin type surface already supports `Hooks.tool`, so this is a missing plugin contract rather than an upstream API limitation.",
          `Current hook keys from src/index.ts: ${hookKeys.join(", ") || "(none)"}.`,
          `Current tool keys: ${toolKeys.join(", ") || "(missing Hooks.tool registry)"}.`,
        ].join("\n"),
      );
    }

    assert.deepEqual(toolKeys, ["compression_mark"]);
  });
});

test("compression_mark v1 resolves visible ids, returns a replayable mark id, and uses the tool-call host message as anchor", async () => {
  await withLoadedPluginHooks(async ({ hooks, tempDirectory }) => {
    const sessionID = "test-session";
    const store = createSqliteSessionStateStore({
      pluginDirectory: tempDirectory,
      sessionID,
    });

    try {
      const canonicalMessages = [
        createEnvelope(
          createMessage({ id: "user-1", role: "user", created: 1 }),
          [createTextPart("user-1", "hello")],
        ),
        createEnvelope(
          createMessage({ id: "assistant-1", role: "assistant", created: 2 }),
          [createTextPart("assistant-1", "draft")],
        ),
        createEnvelope(
          createMessage({ id: "user-2", role: "user", created: 3 }),
          [createTextPart("user-2", "next")],
        ),
      ];

      store.syncCanonicalHostMessages({
        revision: "rev-cutover-1",
        syncedAtMs: 3,
        messages: canonicalMessages.map((message) => ({
          hostMessageID: message.info.id,
          canonicalMessageID: message.info.id,
          role: message.info.role,
          hostCreatedAtMs: message.info.time.created,
        })),
      });

      const projectedMessages = materializeProjectedMessages(
        buildProjectedMessages({
          messages: canonicalMessages,
          store,
        }).projectedMessages,
      );
      const compressionMark = readCompressionMarkToolFromHooks(hooks);
      const output = await compressionMark.execute(
        {
          contractVersion: "v1",
          mode: "compact",
          target: {
            startVisibleMessageID: readVisibleMessageID(projectedMessages[1]),
            endVisibleMessageID: readVisibleMessageID(projectedMessages[2]),
          },
        },
        createToolContext({
          tempDirectory,
          sessionID,
          messageID: "assistant-mark-call-1",
          messages: projectedMessages,
        }),
      );

      assert.match(output, /^m_[0-9a-f]{32}$/u);
      assert.equal(
        store.getHostMessage("assistant-mark-call-1")?.canonicalPresent,
        true,
      );
      const repeatedOutput = await compressionMark.execute(
        {
          contractVersion: "v1",
          mode: "compact",
          target: {
            startVisibleMessageID: readVisibleMessageID(projectedMessages[1]),
            endVisibleMessageID: readVisibleMessageID(projectedMessages[2]),
          },
        },
        createToolContext({
          tempDirectory,
          sessionID,
          messageID: "assistant-mark-call-1",
          messages: projectedMessages,
        }),
      );
      assert.equal(repeatedOutput, output);

      const projection = buildProjectedMessages({
        messages: [
          ...canonicalMessages,
          createEnvelope(
            createMessage({
              id: "assistant-mark-call-1",
              role: "assistant",
              created: 4,
            }),
            [createTextPart("assistant-mark-call-1", output)],
          ),
        ],
        store,
      });
      assert.deepEqual(projection.hiddenToolCallMessageIDs, [
        "assistant-mark-call-1",
      ]);
    } finally {
      store.close();
    }
  });
});

test("compression_mark v1 rejects mode=delete when current policy does not allow delete", async () => {
  const policyDenied = false;
  await withLoadedPluginHooks(async ({ tempDirectory }) => {
    const sessionID = "test-session";
    const store = createSqliteSessionStateStore({
      pluginDirectory: tempDirectory,
      sessionID,
    });

    try {
      const canonicalMessages = [
        createEnvelope(
          createMessage({ id: "user-1", role: "user", created: 1 }),
          [createTextPart("user-1", "hello")],
        ),
        createEnvelope(
          createMessage({ id: "assistant-1", role: "assistant", created: 2 }),
          [createTextPart("assistant-1", "draft")],
        ),
      ];

      store.syncCanonicalHostMessages({
        revision: "rev-cutover-deny",
        syncedAtMs: 2,
        messages: canonicalMessages.map((message) => ({
          hostMessageID: message.info.id,
          canonicalMessageID: message.info.id,
          role: message.info.role,
          hostCreatedAtMs: message.info.time.created,
        })),
      });

      const projectedMessages = materializeProjectedMessages(
        buildProjectedMessages({
          messages: canonicalMessages,
          store,
        }).projectedMessages,
      );
      const deniedCompressionMark = await createCompressionMarkToolForTest({
        pluginDirectory: tempDirectory,
        isDeleteModeAllowed: () => policyDenied,
      });

      await assert.rejects(
        deniedCompressionMark.execute(
          {
            contractVersion: "v1",
            mode: "delete",
            target: {
              startVisibleMessageID: readVisibleMessageID(projectedMessages[0]),
              endVisibleMessageID: readVisibleMessageID(projectedMessages[1]),
            },
          },
          createToolContext({
            tempDirectory,
            sessionID,
            messageID: "assistant-mark-call-denied",
            messages: projectedMessages,
          }),
        ),
        /compression_mark mode=delete is not allowed by the current policy\./u,
      );
      assert.equal(
        store.getMarkByToolCallMessageID("assistant-mark-call-denied"),
        undefined,
      );
    } finally {
      store.close();
    }
  });
});

test("compression_mark v1 accepts compact mode even when delete is currently allowed", async () => {
  await withLoadedPluginHooks(async ({ tempDirectory }) => {
    const sessionID = "test-session";
    const store = createSqliteSessionStateStore({
      pluginDirectory: tempDirectory,
      sessionID,
    });

    try {
      const canonicalMessages = [
        createEnvelope(
          createMessage({ id: "assistant-1", role: "assistant", created: 1 }),
          [createTextPart("assistant-1", "draft")],
        ),
        createEnvelope(
          createMessage({ id: "user-1", role: "user", created: 2 }),
          [createTextPart("user-1", "follow-up")],
        ),
      ];

      store.syncCanonicalHostMessages({
        revision: "rev-cutover-policy-allowed",
        syncedAtMs: 2,
        messages: canonicalMessages.map((message) => ({
          hostMessageID: message.info.id,
          canonicalMessageID: message.info.id,
          role: message.info.role,
          hostCreatedAtMs: message.info.time.created,
        })),
      });

      const projectedMessages = materializeProjectedMessages(
        buildProjectedMessages({
          messages: canonicalMessages,
          store,
        }).projectedMessages,
      );
      const policyAllowedCompressionMark = await createCompressionMarkToolForTest({
        pluginDirectory: tempDirectory,
        isDeleteModeAllowed: () => true,
      });

      const output = await policyAllowedCompressionMark.execute(
        {
          contractVersion: "v1",
          mode: "compact",
          target: {
            startVisibleMessageID: readVisibleMessageID(projectedMessages[0]),
            endVisibleMessageID: readVisibleMessageID(projectedMessages[1]),
          },
        },
        createToolContext({
          tempDirectory,
          sessionID,
          messageID: "assistant-mark-call-policy-allowed",
          messages: projectedMessages,
        }),
      );

      assert.match(output, /^m_[0-9a-f]{32}$/u);
    } finally {
      store.close();
    }
  });
});

test("compression_mark replay semantics stay keyed to transcript order rather than durable mark row order", async () => {
  await withLoadedPluginHooks(async ({ tempDirectory }) => {
    const sessionID = "test-session";
    const store = createSqliteSessionStateStore({
      pluginDirectory: tempDirectory,
      sessionID,
    });

    try {
      const canonicalMessages = [
        createEnvelope(
          createMessage({ id: "assistant-1", role: "assistant", created: 100 }),
          [createTextPart("assistant-1", "alpha")],
        ),
      ];
      const earlierMark = await appendReplayFirstCompressionMark({
        pluginDirectory: tempDirectory,
        store,
        sessionID,
        transcript: canonicalMessages,
        messageID: "assistant-mark-call-earlier",
        messageCreatedAtMs: 999,
        mode: "compact",
        startHostMessageID: "assistant-1",
      });
      const laterMark = await appendReplayFirstCompressionMark({
        pluginDirectory: tempDirectory,
        store,
        sessionID,
        transcript: earlierMark.transcriptAfterCall,
        messageID: "assistant-mark-call-later",
        messageCreatedAtMs: 1,
        mode: "compact",
        startHostMessageID: "assistant-1",
      });
      store.commitReplacementResultGroup({
        primaryMarkID: earlierMark.markID,
        executionMode: "compact",
        committedAtMs: 11,
        items: [
          {
            sourceSnapshot: {
              messages: [{ hostMessageID: "assistant-1", role: "assistant" }],
            },
            contentText: "Earlier transcript summary should not win.",
          },
        ],
      });
      store.commitReplacementResultGroup({
        primaryMarkID: laterMark.markID,
        executionMode: "compact",
        committedAtMs: 12,
        items: [
          {
            sourceSnapshot: {
              messages: [{ hostMessageID: "assistant-1", role: "assistant" }],
            },
            contentText: "Later transcript summary wins.",
          },
        ],
      });

      const projectedMessages = materializeProjectedMessages(
        buildProjectedMessages({
          messages: laterMark.transcriptAfterCall,
          store,
        }).projectedMessages,
      );

      assert.deepEqual(projectedMessages.map((message) => readText(message)), [
        `[referable_000001_${computeVisibleChecksum("assistant-1")}] Later transcript summary wins.`,
      ]);
    } finally {
      store.close();
    }
  });
});

test("compression_mark remains callable during lock and late marks stay out of the frozen batch", async () => {
  await withLoadedPluginHooks(async ({ hooks, tempDirectory }) => {
    const sessionID = "test-session";
    const lockDirectory = join(tempDirectory, "locks");
    const store = createSqliteSessionStateStore({
      pluginDirectory: tempDirectory,
      sessionID,
    });

    try {
      const canonicalMessages = [
        createEnvelope(
          createMessage({ id: "user-1", role: "user", created: 1 }),
          [createTextPart("user-1", "hello")],
        ),
        createEnvelope(
          createMessage({ id: "assistant-1", role: "assistant", created: 2 }),
          [createTextPart("assistant-1", "draft")],
        ),
      ];
      const existingMark = await appendReplayFirstCompressionMark({
        pluginDirectory: tempDirectory,
        store,
        hooks,
        sessionID,
        transcript: canonicalMessages,
        messageID: "assistant-mark-call-1",
        messageCreatedAtMs: 3,
        mode: "compact",
        startHostMessageID: "assistant-1",
      });

      const frozen = await freezeCurrentCompactionBatch({
        store,
        lockDirectory,
        sessionID,
        batchID: "batch-lock-1",
      });
      assert.equal(frozen.started, true);
      if (!frozen.started) {
        assert.fail("expected lock-time batch freeze to start");
      }

      const projectedMessages = materializeProjectedMessages(
        buildProjectedMessages({
          messages: existingMark.transcriptAfterCall,
          store,
        }).projectedMessages,
      );
      const toolExecuteBefore = hooks["tool.execute.before"] as
        | ((
            input: { tool: string; sessionID: string; callID: string },
            output: { args: unknown },
          ) => Promise<void>)
        | undefined;
      await toolExecuteBefore?.(
        {
          tool: "compression_mark",
          sessionID,
          callID: "call-lock-1",
        },
        { args: {} },
      );

      const deleteAllowedCompressionMark = await createCompressionMarkToolForTest({
        pluginDirectory: tempDirectory,
        isDeleteModeAllowed: () => true,
      });

      const output = await deleteAllowedCompressionMark.execute(
        {
          contractVersion: "v1",
          mode: "delete",
          target: {
            startVisibleMessageID: readVisibleMessageID(projectedMessages[0]),
            endVisibleMessageID: readVisibleMessageID(projectedMessages[1]),
          },
        },
        createToolContext({
          tempDirectory,
          sessionID,
          messageID: "assistant-mark-call-2",
          messages: projectedMessages,
        }),
      );

      assert.match(output, /^m_[0-9a-f]{32}$/u);
      assert.deepEqual(
        store
          .listCompactionBatchMarks(frozen.persistedBatch.batchID)
          .map((member) => member.markID),
        [existingMark.markID],
      );
    } finally {
      await releaseSessionFileLock({
        lockDirectory,
        sessionID,
      });
      store.close();
    }
  });
});

function createToolContext(input: {
  readonly tempDirectory: string;
  readonly sessionID: string;
  readonly messageID: string;
  readonly messages: ReturnType<
    typeof buildProjectedMessages
  >["projectedMessages"];
}) {
  return {
    sessionID: input.sessionID,
    messageID: input.messageID,
    agent: "main",
    directory: input.tempDirectory,
    worktree: input.tempDirectory,
    abort: new AbortController().signal,
    metadata() {},
    async ask() {},
    messages: input.messages,
  };
}

function createEnvelope(
  info: TransformMessage,
  parts: TransformPart[],
): TransformEnvelope {
  return {
    info,
    parts,
  };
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
    time: { created: input.created },
    agent: "main",
    model: {
      providerID: "provider-1",
      modelID: "gpt-5",
    },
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

function readVisibleMessageID(
  message: { parts: Array<Record<string, unknown>> } | undefined,
): string {
  const textPart = message?.parts.find(
    (part) => part.type === "text" && typeof part.text === "string",
  );
  const text = typeof textPart?.text === "string" ? textPart.text : undefined;
  const match =
    typeof text === "string"
      ? /^\[(?:protected|referable|compressible)_([^\]]+)\]/u.exec(text)
      : null;
  const visibleMessageID = match?.[1];
  if (typeof visibleMessageID !== "string" || visibleMessageID.length === 0) {
    throw new Error(
      `Unable to read visible message id from projected text '${String(text)}'.`,
    );
  }

  return visibleMessageID;
}

function readText(message: { parts: Array<Record<string, unknown>> }): string {
  const textPart = message.parts.find(
    (part) => part.type === "text" && typeof part.text === "string",
  );
  return typeof textPart?.text === "string" ? textPart.text : "";
}
