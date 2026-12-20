import { randomBytes } from "node:crypto";
import type { PluginInput } from "@opencode-ai/plugin";

import type { ProjectedMessageSet } from "../projection/types.js";
import type { CompleteResultGroup } from "../state/result-group-repository.js";
import type { SqliteDatabase } from "../state/sqlite-runtime.js";
import { runInTransaction } from "../state/sidecar-store/helpers.js";
import { markResultGroupApplied } from "../state/sidecar-store/result-groups.js";

export const GLOBAL_REVIEW_THRESHOLD = 200_000;

// OpenCode compares message IDs in chronological order and decodes their first 12 hex digits.
function hostId(prefix: "msg" | "prt"): string {
  const time = (BigInt(Date.now()) * 4096n + 4095n).toString(16).slice(-12).padStart(12, "0");
  return `${prefix}_${time}${randomBytes(7).toString("hex")}`;
}

export const GLOBAL_REVIEW_PROMPT = `<system-reminder source="global-review">
暂时从具体工作中退一步，观察整个任务。

结合用户希望得到的结果、实际已经取得的成果，
以及尚未解决的问题，判断接下来的投入是否合理。

当前工作有价值，并不意味着它仍然最值得投入。
已经付出的成本也不是继续投入的理由。

必要时查阅相关资料，可以准备好后再回答。

在 <global_review> 中简述你的判断、依据和接下来的安排。

如果此前的全局审视或接任判断仍在进行，本次提醒作废；
不要开启另一轮审视，继续完成此前的审视。

根据判断继续工作。调整方向时，将当前工作停在安全、
可恢复的位置，收尾投入与保留成果的价值相称。
</system-reminder>`;

export const TAKEOVER_REVIEW_PROMPT = `<system-reminder source="takeover">
现在，你是刚刚接手这个项目的负责人。

你继承了此前执行者的知识、工作成果和全部可见资料，
也继承了用户已经确认的要求、授权和约束。
此前执行者对工作方向的判断，由你重新评价。

请先了解用户真正希望得到什么，项目为什么这样设计，
目前实际做到了什么，还有哪些重要的使用需求没有得到满足。

查阅必要的主文档、任务约定和实际成果。
依据这些信息，独立判断接下来最值得如何安排工作投入。

然后再考察此前执行者正在做什么，
判断哪些工作值得继续，哪些应该暂停、收尾或调整。

在 <takeover> 中简述你的接任判断、依据和工作安排。
可以先调查，准备好后再回答。

如果此前的全局审视或接任判断仍在进行，本次提醒作废；
不要开启另一轮身份切换，继续完成此前的审视。

完成接任判断后，恢复原来的执行者身份，
按照新的安排继续完成用户委托的任务。
调整安排不改变用户授权和必须完成的要求。
</system-reminder>`;

export interface GlobalReviewState {
  readonly accumulatedTokens: number;
  readonly reviewCount: number;
  readonly pendingMessageId?: string;
  readonly pendingPartId?: string;
  readonly pendingTakeover: boolean;
}

export interface PendingGlobalReviewMessage {
  readonly messageId: string;
  readonly partId: string;
  readonly takeover: boolean;
  readonly text: string;
}

interface GlobalReviewStateRow extends Record<string, unknown> {
  readonly accumulated_tokens: number;
  readonly review_count: number;
  readonly pending_message_id: string | null;
  readonly pending_part_id: string | null;
  readonly pending_takeover: number;
}

/**
 * Commit only result groups present in the final projection. Newly hidden
 * original messages are counted once by sequence, excluding prior applied
 * replacement coverage. Main-session counter changes share a transaction
 * with applied flags so replay cannot double-count after a crash.
 */
export function recordFinalReplacements(
  database: SqliteDatabase,
  projection: ProjectedMessageSet,
): GlobalReviewState {
  const visibleMarkIds = new Set(
    projection.messages
      .filter((message) => message.source === "result-group")
      .map((message) => message.sourceMarkId),
  );
  const incoming = projection.state.resultGroups.filter(
    (group) => !group.applied && visibleMarkIds.has(group.markId),
  );

  return runInTransaction(database, () => {
    const unapplied = incoming.filter((group) => isUnappliedInDatabase(database, group.markId));
    const newlyHiddenTokens = projection.isSubagentSession === false && unapplied.length
      ? countNewlyHiddenTokens(database, projection, unapplied) : 0;
    for (const group of unapplied) markResultGroupApplied(database, group.markId);
    if (!newlyHiddenTokens) return readGlobalReviewState(database);

    database.exec(`
      INSERT OR IGNORE INTO global_review_state (singleton) VALUES (1);
    `);
    database.prepare(`
      UPDATE global_review_state
      SET accumulated_tokens = accumulated_tokens + :tokens
      WHERE singleton = 1
    `).run({ tokens: newlyHiddenTokens });

    let state = readGlobalReviewState(database);
    if (state.accumulatedTokens >= GLOBAL_REVIEW_THRESHOLD && !state.pendingMessageId) {
      const nextReview = state.reviewCount + 1;
      const messageId = hostId("msg");
      const partId = hostId("prt");
      database.prepare(`
        UPDATE global_review_state
        SET pending_message_id = :messageId,
            pending_part_id = :partId,
            pending_takeover = :takeover
        WHERE singleton = 1
      `).run({ messageId, partId, takeover: nextReview % 3 === 0 ? 1 : 0 });
      state = readGlobalReviewState(database);
    }
    return state;
  });
}

export function readGlobalReviewState(database: SqliteDatabase): GlobalReviewState {
  const row = database.prepare<GlobalReviewStateRow>(`
    SELECT accumulated_tokens, review_count, pending_message_id,
           pending_part_id, pending_takeover
    FROM global_review_state
    WHERE singleton = 1
  `).get();
  return {
    accumulatedTokens: row?.accumulated_tokens ?? 0,
    reviewCount: row?.review_count ?? 0,
    ...(row?.pending_message_id ? { pendingMessageId: row.pending_message_id } : {}),
    ...(row?.pending_part_id ? { pendingPartId: row.pending_part_id } : {}),
    pendingTakeover: row?.pending_takeover === 1,
  };
}

export function readPendingGlobalReviewMessage(
  database: SqliteDatabase,
): PendingGlobalReviewMessage | undefined {
  const state = readGlobalReviewState(database);
  if (!state.pendingMessageId || !state.pendingPartId) return undefined;
  return {
    messageId: state.pendingMessageId,
    partId: state.pendingPartId,
    takeover: state.pendingTakeover,
    text: state.pendingTakeover ? TAKEOVER_REVIEW_PROMPT : GLOBAL_REVIEW_PROMPT,
  };
}

/** Clear the cycle only after the host confirms the stable-ID user message. */
export function markGlobalReviewMessageWritten(
  database: SqliteDatabase,
  messageId: string,
): boolean {
  return runInTransaction(database, () => {
    const state = readGlobalReviewState(database);
    if (state.pendingMessageId !== messageId) return false;
    database.prepare(`
      UPDATE global_review_state
      SET accumulated_tokens = 0,
          review_count = review_count + 1,
          pending_message_id = NULL,
          pending_part_id = NULL,
          pending_takeover = 0
      WHERE singleton = 1 AND pending_message_id = :messageId
    `).run({ messageId });
    return true;
  });
}

function countNewlyHiddenTokens(
  database: SqliteDatabase,
  projection: ProjectedMessageSet,
  incoming: readonly CompleteResultGroup[],
): number {
  const counts = new Map(
    projection.state.messagePolicies
      .filter((policy) => policy.visibleKind === "compressible")
      .map((policy) => [policy.sequence, policy.tokenCount]),
  );
  const appliedFragments = database.prepare<{
    readonly source_start_seq: number;
    readonly source_end_seq: number;
  }>(`
    SELECT f.source_start_seq, f.source_end_seq
    FROM result_fragments f
    JOIN result_groups g ON g.mark_id = f.mark_id
    WHERE g.applied = 1
  `).all();
  for (const fragment of appliedFragments) {
    for (let sequence = fragment.source_start_seq; sequence <= fragment.source_end_seq; sequence++) {
      counts.delete(sequence);
    }
  }

  let total = 0;
  for (const group of incoming) {
    for (const fragment of group.fragments) {
      for (let sequence = fragment.sourceStartSeq; sequence <= fragment.sourceEndSeq; sequence++) {
        total += counts.get(sequence) ?? 0;
        counts.delete(sequence);
      }
    }
  }
  return total;
}

function isUnappliedInDatabase(database: SqliteDatabase, markId: string): boolean {
  const row = database.prepare<{ readonly applied: number }>(
    "SELECT applied FROM result_groups WHERE mark_id = :markId",
  ).get({ markId });
  return row?.applied === 0;
}

/** Return a receipt only for the caller that committed the review counter. */
export async function deliverGlobalReview(database: SqliteDatabase, plugin: PluginInput, sessionID: string) {
  const pending = readPendingGlobalReviewMessage(database);
  if (!pending) return;
  const confirm = (confirmedBy: "history" | "prompt-response") => {
    if (!markGlobalReviewMessageWritten(database, pending.messageId)) return;
    return {
      messageId: pending.messageId,
      partId: pending.partId,
      takeover: pending.takeover,
      confirmedBy,
    };
  };
  const path = { id: sessionID };
  const query = { directory: plugin.directory };
  const { data: history } = await plugin.client.session.messages({ path, query, throwOnError: true });
  const existing = history.find(m => m.info.id === pending.messageId);
  // A lost acknowledgement must not reinsert an already persisted turn.
  if (existing?.info.role === "user" && existing.parts.some(p => p.id === pending.partId && p.type === "text" && p.text === pending.text)) {
    return confirm("history");
  }
  if (existing && (existing.info.role !== "user" || existing.parts.length)) {
    throw new Error("Global review message identity conflict");
  }
  const user = history.findLast(m => m.info.role === "user" && m !== existing)?.info;
  if (user?.role !== "user" || !user.agent || !user.model) throw new Error("Missing global review session context");
  const model = user.model as typeof user.model & { variant?: string };
  const body = {
    agent: user.agent,
    model: { providerID: model.providerID, modelID: model.modelID },
    variant: model.variant ?? (user as { variant?: string }).variant,
    tools: user.tools,
    system: user.system,
    messageID: pending.messageId,
    noReply: true,
    parts: [{ type: "text" as const, id: pending.partId, text: pending.text, synthetic: true }],
  };
  const { data } = await plugin.client.session.prompt({ path, query, body, throwOnError: true });
  // The installed SDK types noReply as an assistant response, but the host returns the created user.
  if (data?.info?.id !== pending.messageId || String(data.info.role) !== "user" ||
      !data.parts.some(p => p.id === pending.partId && p.type === "text" && p.text === pending.text)) {
    throw new Error("Host did not confirm the global review message and text part");
  }
  return confirm("prompt-response");
}
