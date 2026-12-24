# opencode-context-compression — Docs Index

Project: /root/_/opencode/opencode-context-compression
Purpose: 记录本子项目当前最新设计与正式实现参考。
Current Stage: 实现参考与验收

## Summary

当前 docs 承载最新设计与当前正式实现参考，重点覆盖系统总览、消息投影、压缩与删除许可、运行时模型、配置面、验证边界，以及 operator / prompt 相关使用说明。排查真实宿主 session 时，先读 operator live artifact 入口，确认会话、runtime log 尾部、debug snapshot、sidecar database 与 lock 的真相源。压缩输入与 token 估算现已共享同一条文本口径：只保留 `text + tool input/output`，不再把 `reasoning`、`patch`、`file` 当成独立文本来源。主模型通过 `hint` 指定保留事项，压缩模型核对原文并输出单个 `<work_record>`；具体保留与映射规则见 prompt 资产约定。Compaction 模型响应采用 JSON envelope，按 `plan`、`compression_output`、可选 `explanation` 顺序生成，只有 `compression_output` 参与映射与持久化；每次发送只执行一轮完整模型链，整链失败累计一次，达到 `compressing.maxFailureCount` 后才停止自动执行，默认上限为 `99999`。DeepSeek provider 或模型使用 `reasoning_effort: "medium"`。基础 reminder 通过 no-op 工具调用 / 工具结果对承载；cpmark 在高位第 1、4、7 条 reminder 的完整工具结果后附加 projection-only synthetic user，均不写入宿主历史。压缩执行已去掉 pending 中转，N+1 在 `messages.transform` 末尾直接启动后台压缩；result group 替换门槛解耦与 send-entry-gate 缩小已实现。sidecar schema bootstrap 必须增量创建/迁移当前表，已知 legacy `pending_compactions` 只能被单表清理，不能触发整库 reset。涉及当前设计契约、运行时边界、工具用法或 prompt 评估时，应先读本目录。

---

## Architecture

[architecture/system-overview.md] — 已实现/半实现并列：系统总览、真相源与主组件边界
[architecture/runtime-model.md] — 已实现/半实现并列：运行时模型、sidecar 布局与模块职责
[architecture/verification-boundary.md] — 已实现：自动化测试、live verification 与 truth boundary

## Projection

[projection/message-classification-and-visible-state.md] — 已实现：消息分类、visible state 与可见世界规则
[projection/visible-id-system.md] — 已实现：visible id 规则、落库映射与渲染约束
[projection/projection-rules.md] — 已实现/半实现并列：replacement、artifact 清理与最终投影规则

## Compaction

[提醒系统](compaction/reminder-system.md) — 压缩与退役提醒、词元口径、全局审视和接任判断的触发与持久化
[compaction/allow-delete.md] — delete 准入、有效信息提炼、混合输入与保留标准
[compaction/mark-tool-contract.md] — 已实现：`compression_mark` / `compression_inspect` 公共契约与 replay 入口语义
[compaction/recall-tool-contract.md] — `compression_recall` 原始内容回查、delete 生效覆盖拒绝与错误契约
[compaction/compaction-lifecycle.md] — 压缩生命周期、replay-first 模型与 fallback 行为；压缩执行 N+1 直接启动，替换门槛解耦与 send-entry-gate 缩小已实现
[compaction/model-visible-transcript.md] — 已实现：压缩输入、token 估算与 tool 渲染共享的模型可见 transcript 契约
[compaction/lock-and-send-gate.md] — lock 保留、send-entry-gate 仅在"该替换但压缩未完成"时阻塞
[compaction/failure-handling-and-user-notice.md] — 半实现：跨发送累计整链失败、可配置停止上限与自动跳过已实现；database-backed toast 和 user-role notice 未实现

## Config

[config/runtime-config-surface.md] — 已实现：配置字段、env 覆盖与 metadata 边界
[config/prompt-assets.md] — prompt 资产、compact / delete 职责与硬约束

## Operator

[operator/live-artifact-investigation.md] — 已实现：真实宿主 session、runtime log 尾部、debug snapshot、sidecar database、lock 与 result fragment sequence repair 的排查入口
[operator/compaction-records.md] — 已实现：每次压缩模型请求的输入 / 原始输出记录目录与文件命名契约
[operator/compression-mark-usage.md] — 已实现：`compression_mark` / `compression_inspect` 工具使用说明与常见错误
[operator/json-snapshot-trimming.md] — 已实现：调试快照 JSON 的安全读取方法
[operator/runtime-config-live-validation-runbook.md] — 已实现：runtime config 在真实宿主中的验证 runbook
[终端面板与完整分叉](operator/tui-panel.md) — `/cpfork` 继承压缩状态、四档词元、审视进度、缓存及工具图表

## Prompting

[prompting/compaction-prompt-evaluation.md] — 已实现：如何评估 `prompts/compaction.md` 的压缩质量

## Migration

[migration/design-and-memory-cutover-map.md] — 旧 `DESIGN.md` / `notepad` / `notepads` 向新 docs / knowledge_database 的迁移图
