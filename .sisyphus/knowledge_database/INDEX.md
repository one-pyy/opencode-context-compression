# opencode-context-compression — Knowledge Database Index

Project: /root/_/opencode/opencode-context-compression
Purpose: 记录本子项目中具有长期价值的决策、问题、规律与教程。

---

## Summary

这个知识库承接具有长期价值的设计决策、历史问题、运行规律与可复用教程。最新设计与当前正式实现参考应进入 `docs/`；这里保留的是能帮助未来避免重复踩坑、理解演化背景、或复用既有判断方法的 durable 信息。最新高风险陷阱包括：legacy sidecar 表不能触发整库 schema reset；压缩输入使用 text-only 与完整 tool object fallback 两套错误口径；repo-owned runtime artifacts 误用 live `PluginInput.directory` 导致记录写到宿主目录而不是插件仓库。最新架构决策：cpmark 改为锚点前缀判定的投影升级层，高位第 1、4、7 条 reminder 附加 synthetic user，不写宿主历史。压缩调度改为异步压缩 + 替换门槛解耦——N+1 在 `messages.transform` 末尾直接启动后台压缩（去掉 pending 中转和 `chat.params` 调度），result group 入库后不立即替换，替换由 token 达标或 idle 超阈值触发，send-entry-gate 缩小到仅在"该替换但压缩未完成"时阻塞（复用 lock 超时），lock 保留防并发。失败重试按请求边界分隔：每次发送只执行一轮完整模型链，整链失败跨发送累计；停止上限由 `compressing.maxFailureCount` 配置，默认 `99999`。

## Decisions

[decisions/2026-04-02_dcp-runtime-uses-sidecar-gated-compaction-and-derived-reminders.md] — 旧阶段曾收敛到 host history + sidecar + gate 的主线，可作为演化背景参考 #history #architecture #runtime
[decisions/2026-04-22_repo-owned-operator-contract-remains-the-doc-truth-boundary.md] — operator-facing 文档与 live verification 必须继续坚持 repo-owned truth boundary #operator #docs #verification #contract
[decisions/2026-04-22_design-contract-keeps-token-cadence-and-delete-permission.md] — 设计契约继续采用 token cadence reminder 与真实 delete permission 语义 #design #reminder #delete-permission #contract
[decisions/2026-04-22_assistant-visible-id-rendering-rule.md] — assistant 与 tool result 的 visible id 渲染规则收敛为稳定前置模式 #visible-id #rendering #projection #design
[decisions/2026-04-26_accept-one-turn-delayed-opportunistic-compaction-execution.md] — 当前接受一轮延迟的 opportunistic compaction execution，不把它当作启动慢 bug #compaction #scheduler #runtime #lifecycle #architecture
[decisions/2026-07-03_async-compaction-with-decoupled-replacement-gate.md] — 压缩 N+1 启动并解耦替换门槛；每次发送只跑一轮完整模型链，跨发送失败上限配置化且默认 99999 #compaction #architecture #runtime #scheduling #async #replacement-gate #retry #failure-handling
[decisions/2026-11-22_cpmark-user-reminders-use-deterministic-projection-cadence.md] — cpmark 按锚点前缀升级第 1、4、7 条高位 reminder 为附加 synthetic user，不写宿主历史 #cpmark #projection #reminder #architecture #runtime

## Issues

[issues/2026-04-03_bun-sqlite-runtime-compat-requires-adapter.md] — Bun-flavored runtime 需要 SQLite adapter 与 named-parameter normalization #runtime #sqlite #bun #trap
[issues/2026-05-12_tool-object-transcript-rendering-bloats-and-omits-compaction-input.md] — 压缩输入必须使用统一模型可见 transcript renderer，不能 text-only 或完整序列化 tool object #compaction #tool-calls #token-estimation #runtime #trap
[issues/2026-06-20_repo-owned-artifacts-must-not-use-plugin-input-directory.md] — repo-owned runtime artifacts 必须用 `runtimeConfig.repoRoot`，不能用 live `PluginInput.directory` #runtime #artifacts #live-debug #trap
[issues/2026-07-05_legacy-sidecar-table-must-not-trigger-destructive-reset.md] — 旧 sidecar 表不能触发整库 schema reset；fragment sequence 错位可用 compaction records 或 OpenCode history timeline 修复 #runtime #sqlite #schema-migration #trap #data-loss

## Learnings

[learnings/2026-10-12_reminder-visibility-is-not-tool-availability.md] — 自动投影的检查结果不证明工具可调用；提醒与宿主角色权限须分开核查 #permissions #reminder #projection #subagent #trap #pattern
[learnings/2026-10-11_referable-endpoints-must-share-persistent-visible-numbering.md] — 摘要端点混用重放位置与原文持久编号会造成清单假重叠；先按消息身份换算再判覆盖，零文本条目可计为 0 #visible-id #projection #inspect #sequence #trap
[learnings/2026-04-22_hook-observation-and-session-prompt-transport-must-stay-separated.md] — seam observation 与默认 compaction transport 选择必须分开判断 #hooks #transport #seams #runtime #pattern
[learnings/2026-04-22_batch-lock-must-not-outlive-undurable-freeze.md] — 先拿 lock 后写 batch 时，持久化失败必须立即清锁 #lock #batch #compaction #runtime #trap
[learnings/2026-04-22_send-entry-wait-must-join-lock-and-batch-status.md] — send-entry wait 必须联合 live lock 与 batch terminal status 判断结果 #send-gate #lock #batch-status #runtime #pattern
[learnings/2026-04-22_transform-hook-role-surface-cannot-express-literal-system-artifacts.md] — 当前 transform hook 类型面不应被误当作可随意输出字面 system-role artifact #projection #types #hooks #artifact #pattern
[learnings/2026-04-26_scheduler-must-use-sidecar-visible-id-truth.md] — 调度器消费 mark range 时必须使用 sidecar 持久 visible id，不能按当前 replay sequence 重算 #visible-id #scheduler #sidecar #runtime #trap
[learnings/2026-04-26_runtime-state-must-not-rewrite-history-prefix.md] — 生命周期状态与全局摘要阈值不得反改历史前缀；提醒用锚点前缀累计量保护缓存 #projection #cache #tool-result #runtime #trap
[learnings/2026-06-28_child-agent-task-sessions-are-plugin-visible.md] — `task(session_id=...)` 子 agent 会话会进入插件 seam，问答式执行需由主 agent 续轮编排 #subagent #task-session #runtime #projection #seams #pattern

## Tutorials

[tutorials/2026-04-22_repo-owned-operator-docs-and-live-verification-maintenance.md] — operator docs / live verification / durable memory 的协同维护流程 #operator #verification #docs #workflow
[tutorials/2026-04-22_read-design-and-changelog-without-confusing-target-and-current-state.md] — 阅读 design 与 changelog 时区分目标态和当前态的标准流程 #design #changelog #workflow #docs
[tutorials/2026-04-22_live-host-debug-needs-correct-config-activation-and-artifact-truth.md] — 真实宿主调试时如何先确认配置激活与 artifact truth #live-debug #artifacts #verification #workflow

## Problems

[problems/2026-03-31_dcp-current-runtime-still-trails-target-lifecycle.md] — 当前运行时仍落后于目标生命周期模型 #runtime #lifecycle #gap
