# 下一步上下文：tool-message-failure-rewrite-gaps

日期：2026-04-24

## 核心目标

让被 reject / failed 的 `compression_mark` 在最终投影中稳定表现为 `ok:false` 的失败 tool 结果，并保留真实失败原因，而不是只显示泛化错误或根本没有被改写。

## 用户用意猜测

- [高置信] 用户真正关心的是“失败必须在会话里可见且具体”，因为仅靠 runtime log 不足以让后续模型理解哪些 mark 已失败、为什么失败。（依据：用户明确要求把 `targets an unknown or reversed visible-id range` 这类具体原因写进去）
- [高置信] 用户已经不接受“理论上会替换”这种回答；如果投影里看不到 `ok:false`，他会直接把它判定为没替换成功。（依据：用户原话：“如果你自己看那些mark tool结果不是ok false，就说明没替换”）

## 已确认事实

- `projection-builder.ts` 会构建 `failedToolMessageIds`，把冲突 mark 或“无 pending 且无 result group”的 mark 视为失败来源消息。（来源：`src/projection/projection-builder.ts`）
- `rendering.ts` 在 `renderOriginalRange()` 中，如果某条消息的 `canonicalId` 位于 `failedToolMessageIds`，会把 `compression_mark` 工具输出改写为统一的失败 payload：`{"ok":false,"errorCode":"COMPACTION_FAILED","message":"Mark failed to compact: execution failed or range was invalid."}`。（来源：`src/projection/rendering.ts`）
- 当前统一失败 payload 只给泛化 message，不保留具体失败原因。（来源：`src/projection/rendering.ts`）
- 在 session `ses_24532e3deffeKnyE0MHISwTFXF` 中，后期有 `rejected: 7`，并且冲突原因大量是 `targets an unknown or reversed visible-id range and is excluded from the coverage tree.`（来源：该 session 的 `runtime-events.jsonl`）
- 用户明确指出：如果这些 mark tool 结果不是 `ok:false`，那就说明当前 reject → tool message 回写并不完整。（来源：用户原话）

## 推断与判断

- [高置信] 现有实现即使生效，也只会写入泛化失败消息，不能满足用户对“具体失败原因必须进 tool result”的要求。（依据：`src/projection/rendering.ts` 当前写死的 message）
- [高置信] 现有 `failedToolMessageIds` 机制很可能不能覆盖所有 reject 场景，否则用户就不会在实际会话中观察到“不是 ok:false”的情况。（依据：用户观察 + 当前逻辑只用 `sourceMessageId` / pending / resultGroup 间接推断失败）
- [中置信] `unknown or reversed visible-id range` 这类冲突发生在 mark tree / replay 解释阶段，而不是工具调用立即返回阶段，因此当前单点替换逻辑可能拿不到足够精确的错误来源映射。（依据：session 日志中的 conflicts 与 rejected 并存现象）

## 相关上下文入口

- `src/projection/projection-builder.ts` — 失败 mark 如何被归入 `failedToolMessageIds` 的入口。
- `src/projection/rendering.ts` — 当前 tool message 失败改写的唯一已知位置。
- `logs/runtime-events.jsonl` 中 session `ses_24532e3deffeKnyE0MHISwTFXF` — 真实可复核样本，显示 `rejected: 7` 与多个 `unknown or reversed visible-id range` 冲突。
- `src/projection/types.ts` — `ProjectedPromptMessage` 结构与 synthetic/result-group/canonical 的角色边界。

## 项目相关概要

- 当前投影层不是直接改宿主历史，而是在 `messages.transform` 阶段重建可见消息。
- `compression_mark` 工具结果如果要被“改成失败”，本质上是对 canonical tool message parts 的投影重写，不是改数据库 result group。
- 当前失败来源的判定混合了 conflict、pending、resultGroup 缺失等信号，因此 reject 语义并不一定在工具调用当下就被稳定固化。

## 约束与边界

- 不要再使用泛化 message 替代真实失败原因。
- 如果最终投影里某个 rejected mark 不是 `ok:false`，应视为当前机制未完整覆盖，而不是用户误读。
- 失败原因应尽量保留原始高信号文本，例如 `targets an unknown or reversed visible-id range`，不要降级成模糊表述。

## 本轮明确避免事项

- 不要再回答“设计上会替换”而不核实真实投影结果。
- 不要把“文案不够具体”误说成唯一问题；当前还存在“并非所有 rejected mark 都被稳定改写”的风险。
- 不要把日志里的 conflict/reject 与用户实际看到的 tool result 脱钩讨论。

## 缺失信息 / 待确认输入

- 还没有逐条对照用户实际看到的那几条 rejected mark 的最终投影快照，因此哪些 rejected mark 没被改写、哪些只是 message 太泛化，尚未完全枚举。
- 还没有确定最合适的 failure reason 来源：是直接沿用 conflict text、还是在 sidecar / projection state 中新增更精确的 failure reason 映射。

## 风险与未决问题

- 如果 failure reason 只在运行时日志里存在，而 projection 重写拿不到原始原因，后续实现可能需要新增 durable failure reason 存储。
- 如果同一 tool message 既可能因为 conflict 失败，也可能因为后台执行失败，最终 `ok:false` payload 的来源优先级需要明确，否则容易覆盖错原因。
