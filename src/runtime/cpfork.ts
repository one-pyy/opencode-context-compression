import { existsSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { formatVisibleId } from "../identity/visible-sequence.js";
import { createFlatPolicyEngine } from "../projection/policy-engine.js";
import type { MarkTreeNode } from "../projection/types.js";
import { createSqliteDatabase, type SqliteDatabase } from "../state/sqlite-runtime.js";
import { runInTransaction } from "../state/sidecar-store/helpers.js";
import { insertCommittedResultGroup, listResultGroups, markResultGroupApplied } from "../state/sidecar-store/result-groups.js";
import { ensureLockedSidecarSchema } from "../state/sidecar-store/schema.js";
import { listVisibleIDs } from "../state/sidecar-store/visible-ids.js";
import { readGlobalReviewState } from "./global-review.js";
import { buildReplayedHistoryFromSessionMessages, type SessionMessageEnvelope } from "./session-history.js";
import { resolveSessionDatabasePath } from "./sidecar-layout.js";

export interface ForkHost {
  messages(sessionID: string): Promise<readonly SessionMessageEnvelope[]>;
  fork(sessionID: string): Promise<string>;
}

function readSnapshot(db: SqliteDatabase) {
  return { ids: listVisibleIDs(db), groups: listResultGroups(db), review: readGlobalReviewState(db) };
}

type Snapshot = ReturnType<typeof readSnapshot>;

function sourceSnapshot(path: string): Snapshot {
  if (!existsSync(path)) throw new Error("找不到当前会话的压缩库，请确认本机已启用压缩插件。");
  // A background compaction may commit while the host is copying messages.
  // Capture one consistent snapshot without running migrations on the original.
  const db = createSqliteDatabase(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    const snapshot = readSnapshot(db);
    db.exec("COMMIT");
    if (snapshot.review.pendingMessageId) throw new Error("正在写入审视提醒，请稍后重试。");
    return snapshot;
  } finally {
    db.close();
  }
}

function mapForkMessages(source: readonly SessionMessageEnvelope[], target: readonly SessionMessageEnvelope[],
  sourceID: string, targetID: string) {
  if (source.length !== target.length) throw new Error("分叉消息数量不一致。");
  const ids = new Map<string, string>();
  const seen = new Set<string>();
  for (const [index, original] of source.entries()) {
    const copy = target[index];
    const a = original.info;
    const b = copy.info;
    if (a.sessionID !== sourceID || b.sessionID !== targetID || ids.has(a.id) || seen.has(b.id) ||
        a.role !== b.role || a.time.created !== b.time.created || original.parts.length !== copy.parts.length) {
      throw new Error(`第 ${index + 1} 条消息身份不一致。`);
    }
    ids.set(a.id, b.id);
    seen.add(b.id);
    for (const [partIndex, part] of original.parts.entries()) {
      const cloned = copy.parts[partIndex];
      // Native fork rewrites only these part identifiers and the compaction tail pointer.
      const expected = { ...part, sessionID: targetID, messageID: b.id, id: cloned.id };
      if (expected.type === "compaction" && "tail_start_id" in expected && typeof expected.tail_start_id === "string") {
        expected.tail_start_id = ids.get(expected.tail_start_id);
      }
      if (!isDeepStrictEqual(expected, cloned)) throw new Error(`第 ${index + 1} 条消息内容不一致。`);
    }
  }
  return ids;
}

async function selectForkGroups(sessionId: string, messages: readonly SessionMessageEnvelope[], snapshot: Snapshot) {
  const history = await buildReplayedHistoryFromSessionMessages({ sessionId, readSessionMessages: () => messages });
  // Rollback can leave results whose tool call is no longer part of host history.
  const marks = new Set(history.marks.map(mark => mark.markId));
  const groups = snapshot.groups.filter(group => marks.has(group.markID));
  const tree = createFlatPolicyEngine().buildMarkTree({
    history,
    visibleIdsByCanonicalId: new Map(snapshot.ids.map(row => [row.canonicalID,
      formatVisibleId("compressible", row.visibleSeq, row.visibleBase62)])),
    resultGroups: groups.map(group => ({ ...group, markId: group.markID })),
  });
  const nodes = new Map<string, MarkTreeNode>();
  function visit(node: MarkTreeNode) {
    nodes.set(node.markId, node);
    node.children.forEach(visit);
  }
  tree.marks.forEach(visit);
  for (const group of groups) {
    const node = nodes.get(group.markID);
    if (!node || node.mode !== group.mode || node.startSequence !== group.sourceStartSeq ||
        node.endSequence !== group.sourceEndSeq || group.fragments.some(fragment =>
          fragment.sourceStartSeq < group.sourceStartSeq || fragment.sourceEndSeq > group.sourceEndSeq ||
          fragment.sourceStartSeq > fragment.sourceEndSeq)) {
      throw new Error(`压缩结果 ${group.markID} 与历史标记范围不一致。`);
    }
  }
  return groups;
}

function publishSnapshot(directory: string, targetPath: string, snapshot: Snapshot) {
  const temp = mkdtempSync(join(directory, ".cpfork-"));
  const path = join(temp, "fork.db");
  try {
    const db = createSqliteDatabase(path, { enableForeignKeyConstraints: true });
    try {
      ensureLockedSidecarSchema(db);
      runInTransaction(db, () => {
        const insert = db.prepare(`INSERT INTO visible_sequence_allocations
          (canonical_id, visible_seq, visible_base62, allocated_at)
          VALUES (:canonicalID, :visibleSeq, :visibleBase62, :allocatedAt)`);
        for (const row of snapshot.ids) insert.run({ ...row });
        for (const group of snapshot.groups) {
          insertCommittedResultGroup(db, group);
          if (group.applied) markResultGroupApplied(db, group.markID);
        }
        db.prepare(`INSERT INTO global_review_state (singleton, accumulated_tokens, review_count)
          VALUES (1, :tokens, :count)`).run({ tokens: snapshot.review.accumulatedTokens, count: snapshot.review.reviewCount });
      });
      if (!isDeepStrictEqual(readSnapshot(db), snapshot)) throw new Error("压缩库写入校验失败。");
    } finally {
      db.close();
    }
    // Atomic no-clobber publication: another client may have opened the new session already.
    linkSync(path, targetPath);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Fork the full native session and seed its independent compression state before navigation. */
export async function forkWithCompression(host: ForkHost, directory: string, sourceID: string) {
  const source = await host.messages(sourceID);
  const snapshot = sourceSnapshot(resolveSessionDatabasePath(directory, sourceID));
  const targetID = await host.fork(sourceID);
  try {
    const path = resolveSessionDatabasePath(directory, targetID);
    if (existsSync(path)) throw new Error("目标压缩库已存在，未覆盖。");
    const target = await host.messages(targetID);
    const ids = mapForkMessages(source, target, sourceID, targetID);
    snapshot.ids = snapshot.ids.flatMap(row => {
      const canonicalID = ids.get(row.canonicalID);
      return canonicalID ? [{ ...row, canonicalID }] : [];
    });
    snapshot.groups = await selectForkGroups(targetID, target, snapshot);
    publishSnapshot(directory, path, snapshot);
    return targetID;
  } catch (error) {
    throw new Error(`已创建会话 ${targetID}，压缩状态未能确认，未跳转。${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
