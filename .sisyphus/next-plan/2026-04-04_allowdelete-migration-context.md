# 下一步上下文：allowdelete-migration-context

日期：2026-04-04

## 核心目标

把仓库从旧的 `route=keep|delete` 语义彻底迁到新设计契约：持久层与 mark/source lineage 使用 `allowDelete` 作为删除许可位，运行时 compaction 输入与 committed replacement 使用 `executionMode` 区分本次实际结果；同时把 reminder 配置与资产切到 token cadence 和四份纯文本 prompt 文件。在这个基础上，继续完成尚未收口的 projection 渲染规则、replacement 多命中取最新、README/中文 README 与文档审计同步，以及最终的 typecheck / 测试验证。

## 用户用意猜测

- [高置信] 用户真正关心的是“按设计把仓库迁到正确契约”，而不是做表面字段改名，因为最初要求是先读 `DESIGN-CHANGELOG.zh.md` 与 `DESIGN.md`，再逐项核对代码差异。（依据：用户原话“检查该文档…随后阅读代码库，逐一检查，列出接下来需要修改的功能”）
- [高置信] 用户希望当前轮不要继续无谓调查，而是要么继续实现，要么在要求时立即转成 continuation brief；本轮最后已经明确纠正为“直接写next plan”。（依据：用户原话“那是我改的，快点”“直接写next plan”）
- [中置信] 用户希望下一轮能直接从当前已改状态接续，而不是重新从设计调查开始，因此续接包需要写清楚哪些已经完成、哪些还没收口、哪些是用户自己的工作树改动不要误碰。（依据：用户明确指出 `src/.gitignore` 和 `src/state/` 是他改的）

## 已确认事实

- 已完成的架构裁定：当前仓库不应再让一个字段同时表示“删除许可”和“实际执行结果”；本轮采用的迁移模型是“持久层存 `allowDelete`，运行时 compaction 输入和 committed replacement 存 `executionMode`”。（来源：Oracle 结果 `ses_2a7416cb2ffeRKb4x0vwRHifn6`）
- `src/` 当前已经通过 TypeScript LSP 错误检查，`src` 目录 `.ts` 文件诊断为 0 errors。（来源：`lsp_diagnostics(filePath="/root/_/opencode/opencode-context-compression/src", extension=".ts")`）
- `tests/` 当前已经通过 TypeScript LSP 错误检查，`tests` 目录 `.ts` 文件诊断为 0 errors。（来源：`lsp_diagnostics(filePath="/root/_/opencode/opencode-context-compression/tests", extension=".ts")`）
- 已完成状态层迁移：`src/state/store.ts` 已把 `CompactionRoute` 替换为 `CompactionExecutionMode`，mark/source snapshot/batch member/replacement 的持久记录改成 `allowDelete`，replacement 额外持有 `executionMode`，source fingerprint 现在基于 `allowDelete` 而不是旧 route。（来源：`src/state/store.ts`）
- 已完成 SQLite schema 迁移：`src/state/schema.ts` 已把 schema version 提升到 `2`，并新增迁移，将 `source_snapshots`、`marks`、`compaction_batch_marks` 的 `route` 列迁为 `allow_delete`，`replacements` 增加 `allow_delete` 与 `execution_mode`。（来源：`src/state/schema.ts`）
- 已完成 mark / compaction 主链迁移：`src/marks/mark-service.ts`、`src/compaction/input-builder.ts`、`src/compaction/output-validation.ts`、`src/compaction/runner.ts`、`src/runtime/default-compaction-transport.ts`、`src/tools/compression-mark.ts` 已切到 `allowDelete + executionMode` 模型。（来源：上述文件）
- 已完成 reminder 配置与资产迁移：`src/config/runtime-config.ts`、`src/config/runtime-config.jsonc`、`src/config/runtime-config.schema.json` 已去掉根级 `route`，改为 `softRepeatEveryTokens` / `hardRepeatEveryTokens` 与四路 `promptPaths`；新增了四个 reminder prompt 文件：
  - `prompts/reminder-soft-compact-only.md`
  - `prompts/reminder-soft-delete-allowed.md`
  - `prompts/reminder-hard-compact-only.md`
  - `prompts/reminder-hard-delete-allowed.md`
  （来源：对应文件）
- 已完成 reminder 算法迁移：`src/projection/reminder-service.ts` 现在按 `visibleState === "compressible"` 统计 token，`tool` 已纳入 reminder token 口径；重复 cadence 已从旧 `counter.*` 迁到 token milestone 逻辑。（来源：`src/projection/reminder-service.ts`）
- 已完成 reminder 模板选择的最小局部规则：`src/projection/projection-builder.ts` 现在会根据当前可见上下文里是否存在 `allowDelete=true` 的 active mark，选择 `compactOnly` 或 `deleteAllowed` 的 reminder 文案，而不是依赖全局 route。（来源：`src/projection/projection-builder.ts`）
- 已修完大量测试夹具和断言到新契约：至少包括 `tests/state/sqlite-store.test.ts`、`tests/marks/mark-persistence.test.ts`、`tests/marks/batch-freeze.test.ts`、`tests/compaction/compaction-input.test.ts`、`tests/compaction/compaction-runner.test.ts`、`tests/projection/messages-transform.test.ts`、`tests/projection/projection-builder.test.ts`、`tests/projection/reminder-service.test.ts`、`tests/runtime/send-entry-wait.test.ts`、`tests/cutover/compression-mark-contract.test.ts`、`tests/cutover/runtime-config-precedence.test.ts`、`tests/cutover/scheduler-live-path.test.ts`、`tests/e2e/delete-route.test.ts`、`tests/e2e/plugin-loading-and-compaction.test.ts`、`tests/e2e/plugin-loading-and-projection.test.ts`。（来源：这些测试文件的当前内容 + `tests` LSP diagnostics 为 0）
- 当前工作树仍是未提交状态，没有执行 git commit。（来源：`git status --short`）
- 当前工作树里两个未跟踪路径 `src/.gitignore` 与 `src/state/` 不是本轮需要清理的对象，用户已明确说明那是他的改动，不要误当成我们新增的异常文件处理。（来源：用户原话“那是我改的” + 本轮对话）
- 已写 durable memory 记录，说明这轮设计-实现差异审计和迁移面是一次跨模块迁移，不是局部 bugfix。（来源：`.sisyphus/notepads/problems/2026-04-04_design-contract-audit-shows-code-still-on-legacy-route-reminder-and-rendering-contract.md`）

## 推断与判断

- [高置信] 当前最主要的剩余风险不在源码类型层，而在“行为与文档的一致性”：虽然 `src/` 和 `tests/` 已经恢复到无类型错误，但 README、中文 README、以及文档审计测试仍大概率保留旧 `route`、两份 reminder prompt、占位符模板的描述，需要专门同步。（依据：此前对 `README.md`、`readme.zh.md`、`tests/cutover/docs-and-notepad-contract.test.ts` 的读取；本轮尚未改这些文件）
- [高置信] `src/projection/projection-builder.ts` 仍然没有实现完整的新 assistant/tool 渲染规则；当前主要仍是统一前缀式渲染，而不是“assistant 有正文时前置 id、tool-only turn 才补 assistant shell、每个 tool result 自带独立 msg id”的专门分支。（依据：`src/projection/projection-builder.ts` 当前实现）
- [高置信] `src/state/store.ts` 里的 `findFirstCommittedReplacementForMark` 仍按 `committed_at_ms ASC` 取最早结果，没有切到设计要求的“取最后一条（按最后时间）”。（依据：`src/state/store.ts:1116` 附近实现）
- [中置信] 当前 reminder 的 `allowDelete` 文案选择规则是一个最小、可落地但并不最终的局部策略：它基于当前可见 active mark 的 `allowDelete` 选择文案，而不是基于更强的 target-level policy derivation。这个策略足以让本轮配置与运行时闭环，但下一轮如果要追求完全设计一致，可能还需要再精炼 reminder 的局部语义来源。（依据：`src/projection/projection-builder.ts` 当前 `selectReminderTemplates` 实现）
- [中置信] 虽然 runner 当前通过 `resolveExecutionMode(allowDelete)` 保留了旧 delete 行为兼容（即 `allowDelete=true` 目前仍默认走 `delete`），但这只是为了避免现有 delete 路径测试和行为立即断裂；下一轮如果要完全体现设计里“`allowDelete=true` 下既可 compact 也可 delete”，仍需要一个更明确的内部 execution-mode 选择边界。（依据：`src/compaction/runner.ts` 当前 `resolveExecutionMode` 实现）

## 相关上下文入口

- `src/state/store.ts` — 当前迁移的核心 choke point；这里定义了 `allowDelete`、`executionMode`、source fingerprint、replacement 匹配与持久化语义。
- `src/state/schema.ts` — SQLite schema 已提升到 version 2，并带有 route→allow_delete / execution_mode 的迁移逻辑；下一轮若再改持久层行为，这里是第一入口。
- `src/config/runtime-config.ts` — 新 reminder 配置面、四路 prompt 路径、env 解析都在这里；README 同步时要以这里为准。
- `src/projection/reminder-service.ts` — reminder token cadence 逻辑已迁完；后续若调整 reminder 触发语义，从这里继续。
- `src/projection/projection-builder.ts` — 当前 still pending 的 assistant/tool 渲染规则和 reminder 文案选择都在这里；下一轮很可能从这里继续。
- `src/compaction/runner.ts` — 当前内部 execution mode 决策点在这里；若要把 `allowDelete=true` 从“默认 delete”扩到“可选 compact/delete”，这里是第一入口。
- `tests/cutover/runtime-config-precedence.test.ts` — 新配置面与四路 prompt 当前的主要契约测试入口。
- `tests/e2e/plugin-loading-and-compaction.test.ts` — 真实插件加载、scheduler 路径、request body 注入、delete/keep 行为都在这里集中体现。
- `tests/cutover/docs-and-notepad-contract.test.ts` — README / 中文 README / live guide 的最终文档审计入口；下一轮同步文档时必须一起看。
- `README.md` 与 `readme.zh.md` — 仍保留旧 route / 两份 reminder prompt / placeholder 说明的高风险入口，需要下一轮重点重写。
- `.sisyphus/notepads/problems/2026-04-04_design-contract-audit-shows-code-still-on-legacy-route-reminder-and-rendering-contract.md` — 记录了这次迁移为什么必须是跨模块改造，不宜再退回局部补丁式思路。

## 项目相关概要

- 这个插件的真实主链是：`compression_mark` 工具持久化 mark 与 source snapshot → scheduler 基于 marked-token readiness 触发后台 compaction → runner 构造 canonical compaction input → transport 调模型 → committed replacement 写回 sidecar → `messages.transform` 用 projection builder 渲染 prompt-visible 输出。
- 当前迁移已经把这条主链从旧 `route=keep|delete` 切成了两层：
  - 持久层与 lineage：`allowDelete`
  - 实际执行与 committed outcome：`executionMode`
- reminder 现在也已切到新契约的两个关键点：
  - token-based cadence
  - 四份纯文本 prompt 资产
- 但 projection 的更细粒度渲染规则（assistant/tool 专门格式）还没有完成，所以“数据语义迁移完成”不等于“全部用户可见行为已经与 DESIGN.md 完全一致”。

## 约束与边界

- 不要再把 `route` 重新引入新的源码层协议、数据库字段、source fingerprint、或公开工具契约里；当前已经完成的迁移应被视为新基线。
- 用户已经明确指出某些工作树内容是他的，不要把 `src/.gitignore` 与 `src/state/` 当作本轮“异常未跟踪文件”去清理或回滚。
- 下一轮如果继续实现，不要先重开大范围设计调查；设计边界本轮已经读透并在代码里部分落地，应该直接从剩余缺口继续。
- 不要把 next plan 误当执行清单；它的作用是续接上下文，不是替代实际实现。

## 本轮明确避免事项

- 不要再把用户已经纠正过的工作树状态误判成“异常未跟踪文件”去追问；用户已经明确说那是他改的。（依据：用户原话“那是我改的，快点”）
- 不要在用户要求 next plan 时继续实现；用户已经明确要求“直接写next plan”。
- 不要再走 `background_output` 这种不必要的弯路去取子任务结果；用户已经明确提示“直接去读他的历史”，本轮后半段已改为直接读子会话历史恢复上下文。

## 缺失信息 / 待确认输入

- 还缺一份最终的行为验证结果：本轮只做到 `src/` 与 `tests/` 的 LSP 0 errors，但尚未运行 `npm run typecheck`、cutover 测试、e2e 测试，因此还没有运行时层面的真正收口证据。
- 还缺用户对“剩余部分”优先级的明确认可：是先做 assistant/tool 渲染规则，还是先把 README / docs 审计同步完，还是先做 replacement 最新匹配规则。当前只能依据本轮上下文推断优先级。

## 风险与未决问题

- README、中文 README、live verification guide、以及 `tests/cutover/docs-and-notepad-contract.test.ts` 仍可能严格锁定旧 `route=keep|delete`、两份 reminder prompt、模板占位符等文案；这会在真正跑测试时形成最后一波失败点。
- `findFirstCommittedReplacementForMark` 仍然是“first”语义，而设计要求是“取最后一条（按最后时间）”。如果下一轮先跑 e2e / 状态测试，可能会遇到与设计不一致但类型层面已经看不出来的行为失败。
- assistant/tool 新渲染规则仍未实现：包括 assistant 正文前置 id、tool-only assistant shell、per-tool msg id 前置与 content array 首项插入。相关实现入口仍在 `src/projection/projection-builder.ts`，测试侧也还需要新增/重写。
- 当前 `resolveExecutionMode(allowDelete)` 仍然把 `allowDelete=true` 默认映射为 `delete`，这是兼容性选择，不是最终设计终点。下一轮如果继续补设计一致性，这里会是一个必须重新审视的点。
