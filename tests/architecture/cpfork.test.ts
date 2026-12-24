import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createCanonicalIdentityService } from "../../src/identity/canonical-identity.js";
import { buildReferableMarkerIds, formatVisibleId } from "../../src/identity/visible-sequence.js";
import { createFlatPolicyEngine } from "../../src/projection/policy-engine.js";
import { createProjectionBuilder } from "../../src/projection/projection-builder.js";
import { createStaticReminderService } from "../../src/projection/reminder-service.js";
import { forkWithCompression, type ForkHost } from "../../src/runtime/cpfork.js";
import { readGlobalReviewState } from "../../src/runtime/global-review.js";
import { createHistoryReplayReaderFromSessionMessages, type SessionMessageEnvelope } from "../../src/runtime/session-history.js";
import { createResultGroupRepository } from "../../src/state/result-group-repository.js";
import { openSessionSidecarRepository } from "../../src/state/sidecar-store.js";
import { markResultGroupApplied } from "../../src/state/sidecar-store/result-groups.js";

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "cpfork-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = (id: string) => openSessionSidecarRepository({ databasePath: join(dir, `${id}.db`) });
  const repo = await open("source");
  const allocate = (canonicalID: string) => repo.allocateVisibleID({ canonicalID, visibleKind: "compressible", allocatedAt: "now" });
  allocate("source-1");
  allocate("rolled-back");
  const row = allocate("source-2");
  const endpoint = formatVisibleId("compressible", 3, row.visibleBase62);
  const marker = buildReferableMarkerIds({ markId: "saved", fragmentIndex: 0, sourceStartSeq: 3, sourceEndSeq: 3 });
  for (const markID of ["saved", "retired", "orphan"]) {
    repo.createResultGroup({ markID, mode: markID === "retired" ? "delete" : "compact",
      sourceStartSeq: 2, sourceEndSeq: 2, createdAt: "now", committedAt: "now", executionMode: "test",
      fragments: [{ sourceStartSeq: 2, sourceEndSeq: 2, replacementText: `summary-${markID}` }] });
  }
  markResultGroupApplied(repo.database, "saved");
  repo.database.exec(`INSERT INTO global_review_state (singleton, accumulated_tokens, review_count) VALUES (1, 123, 4);
    INSERT INTO toast_events (event_type, created_at) VALUES ('compression_complete', 'now')`);
  repo.close();
  const messages = async (sessionID: string): Promise<SessionMessageEnvelope[]> => {
    const mark = (markId: string, mode: string, from: string) => ({ type: "tool" as const, tool: "compression_mark", callID: markId,
      state: { status: "completed" as const, title: "mark", time: { start: 1, end: 2 }, metadata: {},
        input: { mode, from, to: from }, output: JSON.stringify({ ok: true, markId }) } });
    return [{ type: "text" as const, text: "same" }, { type: "text" as const, text: "same" },
      mark("saved", "compact", endpoint), mark("retired", "delete", marker.startId)].map((part, index) => {
      const id = `${sessionID}-${index + 1}`;
      return { info: { id, sessionID, role: "assistant", time: { created: 10 + index }, parentID: "user",
        providerID: "test", modelID: "test", mode: "build", path: { cwd: dir, root: dir }, cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
        parts: [{ ...part, sessionID, id: `part-${id}`, messageID: id }] } satisfies SessionMessageEnvelope;
    });
  };
  const host: ForkHost = { messages, fork: async id => id === "source" ? "fork" : "next" };
  return { dir, open, host, messages, row };
}

test("full fork retains numbering gaps, applied summary, pending retirement and independent state across two forks", async t => {
  const { dir, open, host, messages, row } = await fixture(t);
  for (const [from, to] of [["source", "fork"], ["fork", "next"]]) {
    assert.equal(await forkWithCompression(host, dir, from), to);
    const repo = await open(to);
    try {
      assert.deepEqual(repo.readVisibleID(`${to}-2`), { ...row, canonicalID: `${to}-2` });
      assert.equal(repo.readVisibleID("rolled-back"), undefined);
      assert.equal(repo.readResultGroup("orphan"), undefined);
      assert.deepEqual(readGlobalReviewState(repo.database), { accumulatedTokens: 123, reviewCount: 4, pendingTakeover: false });
      assert.equal(repo.database.prepare("SELECT * FROM toast_events").all().length, 0);
      const groups = createResultGroupRepository(repo);
      const builder = createProjectionBuilder({
        historyReplayReader: createHistoryReplayReaderFromSessionMessages({ readSessionMessages: messages }),
        policyEngine: createFlatPolicyEngine(), resultGroupRepository: groups,
        canonicalIdentityService: createCanonicalIdentityService({ visibleIds: groups }),
        reminderService: createStaticReminderService(),
      });
      const initial = await builder.build({ sessionId: to, replacementGateOpen: false });
      assert.deepEqual(initial.conflicts, []);
      assert.deepEqual(initial.messages.filter(m => m.sourceMarkId).map(m => m.sourceMarkId), ["saved"]);
      assert.ok(initial.messages.some(m => m.contentText.includes("summary-saved")));
      assert.ok(!initial.messages.some(m => m.canonicalId === `${to}-2`));
      assert.equal(repo.readVisibleID(`${to}-3`)?.visibleSeq, 4);
      const later = await builder.build({ sessionId: to, replacementGateOpen: true });
      assert.deepEqual(later.messages.filter(m => m.sourceMarkId).map(m => m.sourceMarkId), ["retired"]);
    } finally { repo.close(); }
  }
  const original = await open("source");
  assert.equal(original.readVisibleID("source-3"), undefined);
  assert.equal(original.listResultGroups().length, 3);
  original.close();
});

test("no publication on mismatched history, existing target or broken range", async t => {
  const { dir, open, host, messages } = await fixture(t);
  const bad = await messages("fork");
  const part = bad[1].parts[0];
  if (part.type === "text") part.text = "different";
  await assert.rejects(forkWithCompression({ ...host, messages: id => id === "fork" ? Promise.resolve(bad) : messages(id) }, dir, "source"), /内容不一致/);
  const repo = await open("source");
  repo.database.exec("UPDATE result_groups SET source_end_seq = 3 WHERE mark_id = 'saved'");
  repo.close();
  await assert.rejects(forkWithCompression(host, dir, "source"), /范围不一致/);
  assert.ok(!readdirSync(dir).includes("fork.db"));
  writeFileSync(join(dir, "fork.db"), "existing");
  await assert.rejects(forkWithCompression(host, dir, "source"), /未覆盖/);
  assert.equal(readFileSync(join(dir, "fork.db"), "utf8"), "existing");
});
