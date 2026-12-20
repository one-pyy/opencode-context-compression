import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileBackedRuntimeArtifactRecorder, type RuntimeDiagnosticRecord } from "../../../src/runtime/runtime-artifacts.js";
import { publishCompressionStats } from "../../../src/runtime/compression-stats.js";
import { resolveSessionStatsPath } from "../../../src/runtime/sidecar-layout.js";
import type { PluginInput } from "@opencode-ai/plugin";

import {
  GLOBAL_REVIEW_THRESHOLD,
  TAKEOVER_REVIEW_PROMPT,
  markGlobalReviewMessageWritten,
  readGlobalReviewState,
  readPendingGlobalReviewMessage,
  recordFinalReplacements,
} from "../../../src/runtime/global-review.js";
import { createContextCompressionHooks } from "../../../src/runtime/plugin-hooks.js";
import { loadRuntimeConfig } from "../../../src/config/runtime-config.js";
import { createDefaultMessagesTransformProjector } from "../../../src/runtime/default-messages-transform.js";
import type { MessagesTransformEnvelope } from "../../../src/runtime/messages-transform.js";
import { resolvePluginStateDirectory, resolveSessionDatabasePath } from "../../../src/runtime/sidecar-layout.js";
import { openSessionSidecarRepository } from "../../../src/state/sidecar-store.js";
import { createResultGroupRepository } from "../../../src/state/result-group-repository.js";
import type { ProjectedMessageSet } from "../../../src/projection/types.js";
import type { CompleteResultGroup } from "../../../src/state/result-group-repository.js";
import { createHermeticE2EFixture } from "../harness/fixture.js";

async function reviewFixture(t: TestContext, caseName: string) {
  const pluginDirectory = await mkdtemp(join(tmpdir(), "global-review-"));
  t.after(() => rm(pluginDirectory, { recursive: true, force: true }));
  const { sessionID } = await createHermeticE2EFixture(t, { suite: "interfaces", caseName, repoRoot: pluginDirectory });
  const runtimeLogPath = join(pluginDirectory, "logs/runtime-events.jsonl");
  return {
    pluginDirectory, sessionID,
    runtimeArtifacts: createFileBackedRuntimeArtifactRecorder({ pluginDirectory, runtimeLogPath, loggingLevel: "info" }),
    async confirmations() {
      const lines = (await readFile(runtimeLogPath, "utf8")).trim().split("\n");
      return lines.map((line): RuntimeDiagnosticRecord => JSON.parse(line))
        .filter(entry => entry.scope === "global-review" && entry.severity === "info");
    },
  };
}

test("global review accumulates only newly applied original tokens and triggers at 200k", async (t) => {
  const { repoRoot: pluginDirectory, sessionID } = await createHermeticE2EFixture(t, {
    suite: "interfaces",
    caseName: `global-review-accumulate-${process.pid}-${Date.now()}`,
  });
  const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(pluginDirectory), sessionID);
  const sidecar = await openSessionSidecarRepository({ databasePath });
  t.after(() => sidecar.close());
  const groups = createResultGroupRepository(sidecar);

  async function addGroup(markId: string, sequence: number): Promise<CompleteResultGroup> {
    await groups.upsertCompleteGroup({
      markId,
      mode: "compact",
      executionMode: "compact",
      createdAt: "t",
      committedAt: "t",
      sourceStartSeq: sequence,
      sourceEndSeq: sequence,
      fragments: [{ sourceStartSeq: sequence, sourceEndSeq: sequence, replacementText: "summary" }],
    });
    const group = await groups.getCompleteGroup(markId);
    assert.ok(group);
    return group;
  }

  function projection(input: {
    readonly groups: readonly CompleteResultGroup[];
    readonly policies: readonly { sequence: number; tokenCount: number }[];
    readonly visibleMarkIds: readonly string[];
    readonly child?: boolean;
  }): ProjectedMessageSet {
    return {
      sessionId: sessionID,
      isSubagentSession: input.child ?? false,
      messages: input.visibleMarkIds.map((sourceMarkId) => ({
        source: "result-group",
        sourceMarkId,
        role: "assistant",
        contentText: "summary",
      })),
      state: {
        messagePolicies: input.policies.map((policy) => ({
          canonicalId: `message-${policy.sequence}`,
          sequence: policy.sequence,
          role: "assistant",
          visibleKind: "compressible",
          tokenCount: policy.tokenCount,
        })),
        resultGroups: input.groups,
      },
    } as unknown as ProjectedMessageSet;
  }

  const first = await addGroup("first", 1);
  const firstProjection = projection({
    groups: [first],
    policies: [{ sequence: 1, tokenCount: 120_000 }],
    visibleMarkIds: ["first"],
  });
  assert.equal(recordFinalReplacements(sidecar.database, { ...firstProjection, messages: [] }).accumulatedTokens, 0);
  assert.equal(recordFinalReplacements(sidecar.database, firstProjection).accumulatedTokens, 120_000);
  // A stale transform snapshot cannot count the same result twice.
  assert.equal(recordFinalReplacements(sidecar.database, firstProjection).accumulatedTokens, 120_000);

  const second = await addGroup("second", 2);
  const secondProjection = projection({
    groups: [
      { ...first, applied: true },
      second,
    ],
    policies: [
      { sequence: 1, tokenCount: 120_000 },
      { sequence: 2, tokenCount: GLOBAL_REVIEW_THRESHOLD - 120_000 },
    ],
    visibleMarkIds: ["first", "second"],
  });
  const triggered = recordFinalReplacements(sidecar.database, secondProjection);
  assert.equal(triggered.accumulatedTokens, GLOBAL_REVIEW_THRESHOLD);
  const pending = readPendingGlobalReviewMessage(sidecar.database);
  assert.ok(pending);
  assert.equal(pending.takeover, false);
  assert.match(pending.text, /<system-reminder source="global-review">/);
  assert.match(pending.text, /本次提醒作废/);
  assert.equal(markGlobalReviewMessageWritten(sidecar.database, pending.messageId), true);
  for (const n of [2, 3, 4, 5, 6]) {
    const group = await addGroup(`cycle-${n}`, n + 1);
    const next = projection({ groups: [group], policies: [{sequence: n + 1, tokenCount: 200_001}], visibleMarkIds: [group.markId] });
    recordFinalReplacements(sidecar.database, next);
    const message = readPendingGlobalReviewMessage(sidecar.database)!;
    assert.equal(message.takeover, n === 3 || n === 6);
    assert.match(message.text, /本次提醒作废/);
    assert.equal(markGlobalReviewMessageWritten(sidecar.database, message.messageId), true);
  }
  await groups.upsertCompleteGroup({ markId: "outer", mode: "delete", executionMode: "delete", createdAt: "t", committedAt: "t",
    sourceStartSeq: 1, sourceEndSeq: 8, fragments: [{sourceStartSeq: 1, sourceEndSeq: 8, replacementText: "retired"}] });
  const outer = (await groups.getCompleteGroup("outer"))!;
  const nested = projection({groups: [outer], visibleMarkIds: ["outer"], policies: [
    { sequence: 1, tokenCount: 120_000 }, { sequence: 8, tokenCount: 150_000 },
  ]});
  assert.equal(recordFinalReplacements(sidecar.database, nested).accumulatedTokens, 150_000);
  await publishCompressionStats(pluginDirectory, sessionID, { sessionID, protectedTokenCount: 1, deletableTokenCount: 2,
    compressibleTokenCount: 3, reasoningTokenCount: 4, updatedAt: "t", globalReviewProgressPercent: 0, globalReviewCount: 0 });
  const stats = JSON.parse(await readFile(resolveSessionStatsPath(resolvePluginStateDirectory(pluginDirectory), sessionID), "utf8"));
  assert.equal(stats.globalReviewProgressPercent, 75);
  assert.equal(stats.globalReviewCount, 6);
});

test("idle persists the pending user message; failed writes retain state and successful third write resets it", async (t) => {
  const log = await reviewFixture(t, "global-review-idle");
  const { pluginDirectory, sessionID } = log;
  const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(pluginDirectory), sessionID);
  const sidecar = await openSessionSidecarRepository({ databasePath });
  try {
    sidecar.database.prepare(`
      INSERT INTO global_review_state (
        singleton, accumulated_tokens, review_count,
        pending_message_id, pending_part_id, pending_takeover
      ) VALUES (1, 240000, 2, 'msg-review-3', 'prt-review-3', 1)
    `).run();
  } finally {
    sidecar.close();
  }

  const calls: unknown[] = [];
  let fail = true;
  const pluginInput = {
    directory: pluginDirectory,
    client: {
      session: {
        messages: async () => ({data: [{info: {role: "user", agent: "sisyphus", model: {providerID: "mock", modelID: "mini", variant: "high"}}}]}),
        prompt: async (input: unknown) => {
          calls.push(input);
          if (fail) throw new Error("simulated host write failure");
          return { data: { info: {role: "user", id: "msg-review-3"}, parts: [{id: "prt-review-3", type: "text", text: TAKEOVER_REVIEW_PROMPT}] } };
        },
      },
    },
  } as unknown as PluginInput;
  const hooks = createContextCompressionHooks({ pluginDirectory, pluginInput, runtimeArtifacts: log.runtimeArtifacts });
  const event = { event: { type: "session.idle", properties: { sessionID } } } as const;

  await hooks.event!(event);
  assert.deepEqual(await log.confirmations(), []);
  let stateSidecar = await openSessionSidecarRepository({ databasePath });
  try {
    const state = readGlobalReviewState(stateSidecar.database);
    assert.equal(state.accumulatedTokens, 240_000);
    assert.equal(state.reviewCount, 2);
    assert.equal(state.pendingMessageId, "msg-review-3");
  } finally {
    stateSidecar.close();
  }

  fail = false;
  await Promise.all([hooks.event!(event), hooks.event!(event)]);
  await hooks.event!(event);
  const confirmations = await log.confirmations();
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].sessionID, sessionID);
  assert.deepEqual(confirmations[0].payload, {
    trigger: "session.idle", confirmedBy: "prompt-response", takeover: true,
    messageId: "msg-review-3", partId: "prt-review-3",
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    path: { id: sessionID },
    query: { directory: pluginDirectory },
    body: {
      agent: "sisyphus", model: {providerID: "mock", modelID: "mini"}, variant: "high", system: undefined, tools: undefined,
      messageID: "msg-review-3",
      noReply: true,
      parts: [{
        type: "text",
        id: "prt-review-3",
        text: TAKEOVER_REVIEW_PROMPT,
        synthetic: true,
      }],
    },
    throwOnError: true,
  });
  assert.deepEqual(calls[0], calls[1]);
  const sent = calls[1] as { body: { parts: Array<{ text: string }> } };
  assert.match(sent.body.parts[0]!.text, /<system-reminder source="takeover">/);

  stateSidecar = await openSessionSidecarRepository({ databasePath });
  try {
    const state = readGlobalReviewState(stateSidecar.database);
    assert.equal(state.accumulatedTokens, 0);
    assert.equal(state.reviewCount, 3);
    assert.equal(state.pendingMessageId, undefined);
    assert.equal(markGlobalReviewMessageWritten(stateSidecar.database, "msg-review-3"), false);
  } finally {
    stateSidecar.close();
  }
});

test("subagent replacements are marked applied but do not advance the main-session counter", async (t) => {
  const { repoRoot: pluginDirectory, sessionID } = await createHermeticE2EFixture(t, {
    suite: "interfaces",
    caseName: `global-review-child-${process.pid}-${Date.now()}`,
  });
  const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(pluginDirectory), sessionID);
  const sidecar = await openSessionSidecarRepository({ databasePath });
  t.after(() => sidecar.close());
  const groups = createResultGroupRepository(sidecar);
  await groups.upsertCompleteGroup({
    markId: "child-mark",
    mode: "compact",
    executionMode: "compact",
    createdAt: "t",
    committedAt: "t",
    sourceStartSeq: 1,
    sourceEndSeq: 1,
    fragments: [{ sourceStartSeq: 1, sourceEndSeq: 1, replacementText: "summary" }],
  });
  const group = await groups.getCompleteGroup("child-mark");
  assert.ok(group);
  const state = recordFinalReplacements(sidecar.database, {
    sessionId: sessionID,
    isSubagentSession: true,
    messages: [{ source: "result-group", sourceMarkId: "child-mark", role: "assistant", contentText: "summary" }],
    state: {
      messagePolicies: [{ canonicalId: "child-message", sequence: 1, role: "assistant", visibleKind: "compressible", tokenCount: 250_000 }],
      resultGroups: [group],
    },
  } as unknown as ProjectedMessageSet);
  assert.equal(state.accumulatedTokens, 0);
  assert.equal(state.reviewCount, 0);
  assert.equal((await groups.getCompleteGroup("child-mark"))?.applied, true);
});

test("real mark replay delivers once across parallel tools and recovers a lost receipt after restart", async t => {
  const log = await reviewFixture(t, "global-review-replay");
  const { pluginDirectory, sessionID } = log;
  const runtimeConfig = { ...await loadRuntimeConfig({}), markedTokenAutoCompactionThreshold: 1 };
  const history: MessagesTransformEnvelope[] = [];
  function add(role: "user" | "assistant", text: string) {
    const id = `host-${history.length}`;
    history.push({ info: { id, sessionID, role, agent: "sisyphus", model: {providerID: "mock", modelID: "mini"} },
      parts: [{ type: "text", text, id: `${id}-text`, sessionID, messageID: id }] } as MessagesTransformEnvelope);
  }
  add("user", "继续研究");
  add("assistant", "First completed investigation.");
  const projector = createDefaultMessagesTransformProjector({pluginDirectory, runtimeConfig,
    readSessionMessages: () => history, isSubagentSession: async () => false});
  await projector.project({input: {sessionID}, currentMessages: history, replacementGateOpen: false});
  const p = projector.getLastProjectionState!()!.state.messagePolicies[1];
  assert.ok(p.tokenCount > 0);
  const databasePath = resolveSessionDatabasePath(resolvePluginStateDirectory(pluginDirectory), sessionID);
  const sidecar = await openSessionSidecarRepository({databasePath});
  t.after(() => sidecar.close());
  sidecar.database.prepare("INSERT INTO global_review_state(singleton, accumulated_tokens) VALUES (1,:tokens)").run({tokens: 200_000 - p.tokenCount});
  add("assistant", "Mark completed work.");
  const markId = "mark-replay";
  history.at(-1)!.parts.push({ type: "tool", tool: "compression_mark", callID: markId,
    id: markId, messageID: history.at(-1)!.info.id, sessionID,
    state: { status: "completed", input: {mode: "compact", from: p.visibleId, to: p.visibleId, hint: "retain result"},
      output: JSON.stringify({ok: true, markId}), title: "Mark", metadata: {}, time: {start: 1, end: 2} } });
  await createResultGroupRepository(sidecar).upsertCompleteGroup({markId, mode: "compact", executionMode: "compact", createdAt: "t", committedAt: "t",
    sourceStartSeq: p.sequence, sourceEndSeq: p.sequence,
    fragments: [{sourceStartSeq: p.sequence, sourceEndSeq: p.sequence, replacementText: "Completed work."}]});
  add("assistant", "");
  let writes = 0;
  const pluginInput = {directory: pluginDirectory, client: {session: {
    messages: async () => ({data: history}),
    prompt: async ({body}: {body: {messageID: string; parts: {id: string; text: string}[]}}) => {
      writes++;
      history.push({info: {role: "user", id: body.messageID, sessionID}, parts: body.parts} as MessagesTransformEnvelope);
      throw new Error("response lost after insert");
    },
  }}} as unknown as PluginInput;
  const makeHooks = () => createContextCompressionHooks({pluginDirectory, runtimeConfig, pluginInput, messagesTransformProjector: projector, runtimeArtifacts: log.runtimeArtifacts});
  const hooks = makeHooks();
  // The initial projection had no marks; the first replay sees the new group but the gate is still closed.
  await hooks["experimental.chat.messages.transform"]!({sessionID}, {messages: [...history]});
  assert.equal(sidecar.readResultGroup(markId)?.applied, false);
  assert.equal(readGlobalReviewState(sidecar.database).accumulatedTokens, 200_000 - p.tokenCount);
  const out = {messages: [...history]};
  await hooks["experimental.chat.messages.transform"]!({sessionID}, out);
  assert.equal(sidecar.readResultGroup(markId)?.applied, true);
  assert.equal(readGlobalReviewState(sidecar.database).accumulatedTokens, 200_000);
  assert.equal(writes, 0);
  assert.doesNotMatch(JSON.stringify(out.messages), /<global_review>/);
  await Promise.all(["a", "b"].map(callID => hooks["tool.execute.before"]!({sessionID, tool: "read", callID}, {args:{}})));
  assert.equal(writes, 1);
  assert.equal(readGlobalReviewState(sidecar.database).reviewCount, 0);
  assert.deepEqual(await log.confirmations(), []);
  await makeHooks().event!({event:{type:"session.idle",properties:{sessionID}}});
  assert.deepEqual((await log.confirmations()).map(entry => entry.payload), [{
    trigger: "session.idle", confirmedBy: "history", takeover: false,
    messageId: history.at(-1)!.info.id, partId: history.at(-1)!.parts[0].id,
  }]);
  assert.equal(writes, 1);
  assert.equal(readGlobalReviewState(sidecar.database).reviewCount, 1);
  assert.equal(readGlobalReviewState(sidecar.database).accumulatedTokens, 0);
});
