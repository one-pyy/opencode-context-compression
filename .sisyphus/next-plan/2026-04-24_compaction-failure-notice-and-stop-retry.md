# 下一步上下文：compaction-failure-notice-and-stop-retry

日期：2026-04-24

## 核心目标

让压缩失败在运行时具备稳定、可见、可停止的语义：后台失败时要有明确提醒；同一 `mark_id` 在完整 compaction task 最终失败 3 次后停止自动重试；后续投影里按锚点插入一条给 AI 的 `user-role notice`；若锚点消息不存在则不追加。

## 用户用意猜测

- [高置信] 用户真正关心的是“失败状态必须被准确表达并且不能无限重试”，而不是继续容忍 silent failure 或只靠 runtime log 排查。（依据：用户明确要求三次失败后不再尝试，并要求落库/append）
- [高置信] 用户要求会话内上下文可见的失败提示，而不是只要 UI toast，因为用户明确指定“为 user 消息”“在对应的 msg id 后插入提示消息”。
- [中置信] 用户希望 direct toast 与 database-backed toast 的职责被区分清楚，避免把 successful toast 的来源误判为数据库消费链正常。（依据：本轮多次追问 successful / failure toast 来源）

## 已确认事实

- 当前插件同时存在两条 toast 语义：direct toast 与 database-backed toast 消费链。（来源：`src/compaction/runner/internal-runner.ts`、`src/runtime/plugin-hooks.ts`）
- `internal-runner.ts` 会直接调用 `showCompressionStarted` / `showCompressionCompleted` / `showCompressionFailed`，因此 successful toast 可能来自 direct toast，而不是数据库消费。（来源：`src/compaction/runner/internal-runner.ts`）
- `plugin-hooks.ts` 会读取 `toast_events` 并在下一轮播放 `compression_start` / `compression_complete` / `compression_failed`，然后标记 processed。（来源：`src/runtime/plugin-hooks.ts`）
- 当前仓库里没有找到 `writeToastEvent(...)` 调用点；后台失败路径只写 runtime diagnostic，不写 toast 事件。（来源：`src/runtime/background-compaction-executor.ts`、对 `writeToastEvent` 的全仓库搜索）
- 用户明确新增了约束：失败三次后不再尝试，且这个“三次”必须与模型内部 retry/fallback 区分，只统计同一 `mark_id` 的完整 compaction task 最终失败次数。（来源：用户原话）
- 相关方案文档已写入 `.sisyphus/docs/compaction/failure-handling-and-user-notice.md`，并已从 docs index 链接。（来源：`.sisyphus/docs/compaction/failure-handling-and-user-notice.md`、`.sisyphus/docs/INDEX.md`）

## 推断与判断

- [高置信] 当前更合适的 durable 状态是一张失败状态表，而不是把失败累计和 append notice 继续塞进 `toast_events`，因为 toast 是 UI 事件，append notice 是 projection state。（依据：现有 `toast_events` 只有消费语义；projection 已支持 anchored `user` 消息插入）
- [高置信] `failure_count` 必须按 mark 级 compaction task 终态失败累计，否则一次模型抖动会错误触发“停重试”。（依据：用户原话 + `internal-runner.ts` 内部存在模型链 retry/fallback）
- [中置信] sidecar schema 需要谨慎扩展，因为当前 schema 检查较严格，贸然改表可能影响已有 sidecar 生命周期。（依据：`src/state/sidecar-store/schema.ts`）

## 相关上下文入口

- `.sisyphus/docs/compaction/failure-handling-and-user-notice.md` — 已写好的目标方案文档，定义了失败三次停重试、user-role notice、锚点缺失不追加等规则。
- `.sisyphus/docs/INDEX.md` — 该方案文档已挂载在 docs index 下，可作为正式入口。
- `src/runtime/plugin-hooks.ts` — database-backed toast 的消费端；适合补注释并确认后续 toast 生产链接口。
- `src/runtime/background-compaction-executor.ts` — 后台失败分支与 pending 重试控制的主入口。
- `src/compaction/runner/internal-runner.ts` — direct toast 的现有来源，也是区分“模型内部 retry”与“完整任务最终失败”的关键位置。
- `src/projection/projection-builder.ts` — 当前 projection 会注入 reminder / synthetic `user` 消息，可作为后续 failure notice 追加位置。
- `src/state/sidecar-store/schema.ts` — sidecar 表设计与 schema 约束入口。

## 项目相关概要

- 当前子项目采用 replay-first 模型：mark 的真值来自 host history/tool history replay，不维护独立 marks 真值表。
- sidecar SQLite 负责保存 result groups、visible-id allocations、pending_compactions、toast_events 等运行时状态。
- `messages.transform` 负责最终可见投影；在这个层里插入 `user-role notice` 比依赖单次 toast 更符合“给 AI 看的持久提示”语义。
- direct toast 与 database-backed toast 并存：前者用于立即反馈，后者用于下一轮消费；它们不能互相替代 durable projection notice。

## 约束与边界

- 不要把模型内部 retry/fallback 计入 failure_count。
- 三次失败停重试的计数单位是同一 `mark_id` 的完整 compaction task 最终失败次数。
- user-role notice 是给 AI 的投影消息，不是给真人用户的产品文案。
- 如果锚点 canonical message 不存在，就不 append。
- successful toast 的存在不能被当作 database-backed toast 写入链正常的证据。

## 本轮明确避免事项

- 不要再把“successful 会弹”误写成“数据库 toast 写入链已经通了”。
- 不要再把 `notice_text` 说成“给用户显示的文案”；这里的 user 是 AI 看到的 `role: user`。
- 不要把两张不同语义的链路混成一条：direct toast、database-backed toast、projection notice 必须分开描述。
- 不要把“三次失败”误解成三次模型调用失败。

## 缺失信息 / 待确认输入

- 还没有最终敲定 failure state 的具体表名与字段名；目前文档只固定了语义，不是 schema 定稿。
- 还没有确定成功后 failure state 应该如何持久化清理（保留历史 vs 软 resolved 标记）的最终落库形式。
- 还没有实现 database-backed toast 的生产端，因此“失败时 warning toast”到底是 direct 还是 database-backed，需要在实现时统一口径。

## 风险与未决问题

- sidecar schema 扩展如果处理不当，可能影响已有数据库的兼容性与重建行为。（依据：`src/state/sidecar-store/schema.ts`）
- pending_compactions 当前对失败 mark 没有终态隔离；后续实现时必须避免同一失败 mark 无限重试再次出现。（依据：本轮日志调查结论）
- projection 插入 failure notice 时，如果锚点解析与 visible-id/canonical-id 关系处理不稳，可能出现提示错位或不显示。
