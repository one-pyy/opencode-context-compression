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
如果此前的全局审视或接任判断仍在进行，本次提醒作废，继续完成此前的判断。

现在从负责人的角度审视本次委托。若正在执行，先用 <状态切换> 简述为何切回负责人；已经是负责人就直接审视。暂时放下手头的具体问题。按用户对本次交付的期待，对照实际成果，最影响结果的是什么？
你凭什么判断它最重要？如果眼下最看重的指标变好了，用户的实际处境却可能没变，结合具体场景看看漏掉了什么。没有这种迹象就沿用已有判断。
如果还没在当前做法上花过时间，你现在会怎么安排？比较继续投入、换一种办法或就此交付对本次结果的影响。已有计划和已经付出的成本本身不能证明应该继续。

必要时先查资料。在 <global_review> 中简述判断、能支持取舍的具体证据和决定。可以继续深入，也可以安全收尾，转向其他欠交结果或直接交付。保留可恢复的成果和未履行的承诺，遵守授权。决定集中解决具体问题时再用 <状态切换> 指明切换为执行者及所选问题，不重复审视内容。
</system-reminder>`;

export const TAKEOVER_REVIEW_PROMPT = `<system-reminder source="takeover">
如果此前的全局审视或接任判断仍在进行，本次提醒作废，继续完成此前的判断。

现在，以刚接手这项委托的负责人视角判断。若正在执行，先用 <状态切换> 简述为何切回负责人；已经是负责人就直接审视。继承已有知识、成果和用户确认的要求、授权与约束。先独立判断这次到底要解决什么问题、负责到哪里、做到什么程度才算好。

结合用户的原意、相关的项目取舍和实际成果，即使计划全部完成，用户在这件事上仍可能因为什么失望？分清实际障碍、尚缺的证据和已经解决的问题。局部工作只评价本次交付；受托判断项目整体方向时，再从主文档和实际使用出发，检查项目最重要的需要是否得到满足。

再对照此前执行者对问题的理解、方案和完成标准。哪些投入值得继续、调整或结束？遇到范围外的重要差距，说明影响并交用户决定，不把它变成本次新增任务，也不放弃尚未履行的承诺。

即使你和前任意见一致，也可能只是沿用了同一个假设。若有具体反例或反复出现的纠正，看看双方据以判断的办法能否识别这个问题。优先用用户原例或实际结果检验，别把同一假设衍生出的计划、实现和测试当成相互独立的证据。

可以先调查，已有可靠依据直接复用。准备好后在 <takeover> 中简述用户实际得到的改变、判断依据和决定。由负责人选择继续深入、安全收尾后转向其他欠交结果或交付。换方向前将当前工作停在安全、可恢复的位置。决定集中解决具体问题时再用 <状态切换> 指明切换为执行者及所选问题，不重复审视内容。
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
