# 下一步上下文：new-design-test-cutover

日期：2026-04-06

## 核心目标

让仓库中的测试体系与 `DESIGN.md` 当前权威语义完全一致，尤其是第 15 章的 replay-first 设计；测试不再为当前实现或旧持久化模型让步，而是直接表达新设计的输入边界、运行语义与可观察输出。最终应当变成：测试定义新设计，代码若不符合就暴露失败并继续修改，而不是通过兼容旧 seam 让测试“看起来能过”。

## 用户用意猜测

- [高置信] 用户真正关心的是“落实新 design”，不是把现有实现包装得更体面，也不是局部修补旧测试。（依据：用户明确说“最终目的是落实新design”）
- [高置信] 用户不能接受“test 对齐代码”这种方向，认为 test 应该反过来约束代码；如果 test 为了现状实现妥协，就失去迁移意义。（依据：用户原话“不是test对齐代码。你只要保证test与design完全切合，而且全面即可”）
- [高置信] 用户接受破坏性更改，愿意删掉不适合新设计的测试文件，只要新的测试边界正确。（依据：用户原话“如果改不了，就重写。我们做的是破坏性更改：造输入，验证输出”）
- [中置信] 用户允许检查内部表、日志、mitmproxy 包等内部观察面，但前提是这些检查验证的是新设计下的派生结果，而不是旧设计中的 mark 持久真相源。（依据：用户原话“查内部表也可以，查mitmproxy包也可以，这些都允许，但不允许与旧设计搭上一点边”）

## 已确认事实

- `DESIGN.md` 第 15 章把当前权威语义明确成 replay-first：history 里的 mark tool call 是真相入口，`mode` 是动作语义，`allowDelete` 是 admission gate，hook 通过重放历史 + mark id lookup 渲染结果。（来源：`DESIGN.md:1091-1163`, `DESIGN.md:1127-1163`, `DESIGN.md:1176-1347`）
- 当前实现仍然是混合态：`src/replay/mark-replay.ts` 和 `src/projection/projection-builder.ts` 已经体现 replay-first，但 `src/tools/compression-mark.ts`、`src/runtime/chat-params-scheduler.ts`、`src/marks/batch-freeze.ts` 仍以 `persistMark` / `listMarks` / source snapshot 为主要运行 seam。（来源：`src/replay/mark-replay.ts`, `src/projection/projection-builder.ts`, `src/tools/compression-mark.ts`, `src/runtime/chat-params-scheduler.ts:134-165`, `src/marks/batch-freeze.ts:74-103`）
- 本轮已经做过一轮测试迁移，且跑通了一批目标测试：`tests/cutover/compression-mark-contract.test.ts`、`tests/projection/projection-builder.test.ts`、`tests/projection/reminder-service.test.ts`、`tests/projection/messages-transform.test.ts`、`tests/runtime/send-entry-wait.test.ts`、`tests/marks/batch-freeze.test.ts`、`tests/compaction/compaction-runner.test.ts`、`tests/cutover/legacy-independence.test.ts`、`tests/cutover/scheduler-live-path.test.ts`、`tests/e2e/allow-delete-delete-style.test.ts`、`tests/e2e/plugin-loading-and-projection.test.ts`、`tests/e2e/plugin-loading-and-compaction.test.ts`。（来源：本轮实际 `node --import tsx --test ...` 输出）
- `tests/marks/mark-persistence.test.ts` 已被删除，因为它天然围绕 `persistMark` 这个旧 seam 建模，不适合作为新设计下的测试入口。（来源：本轮 `apply_patch` 删除 `tests/marks/mark-persistence.test.ts`）
- 虽然上轮测试迁移已把很多断言从 `mark.status` / `mark.allowDelete` / `marks` 表转向了 replay/result-group/projection 语义，但仍保留了大量 `persistMark(...)` 作为场景 setup，这一点被用户明确指出不可接受。（来源：本轮 grep 结果；用户原话“db现在不会记录mark节点…如果改不了，就重写”）
- 当前 grep 结果显示，`persistMark(...)` 仍存在于 `tests/runtime/send-entry-wait.test.ts`、`tests/e2e/plugin-loading-and-compaction.test.ts`、`tests/e2e/plugin-loading-and-projection.test.ts`、`tests/e2e/allow-delete-delete-style.test.ts`、`tests/compaction/compaction-input.test.ts`、`tests/marks/batch-freeze.test.ts`、`tests/compaction/compaction-runner.test.ts`、`tests/projection/projection-builder.test.ts`、`tests/projection/messages-transform.test.ts`、`tests/cutover/scheduler-live-path.test.ts`、`tests/cutover/compression-mark-contract.test.ts`。（来源：本轮 `grep pattern="persistMark\\("`）
- 当前 grep 结果还显示，仍有一些测试直接读取内部 state API 或内部表结果，例如 `findLatestCommittedReplacementForMark(...)`、`getReplacementResultGroup(...)`、`listCompactionBatchMarks(...)`、`querySqlite(...)`。（来源：本轮 `grep pattern="querySqlite\\(|getReplacementResultGroup\\(|findLatestCommittedReplacementForMark\\(|listCompactionBatchMarks\\("`）

## 推断与判断

- [高置信] 目前最大的未完成项已经不是“旧断言没改掉”，而是“测试场景入口仍然顺着旧实现 seam 搭建”。也就是测试的断言目标部分已经偏向新设计，但测试方法论还没有完全转成“公共输入 → 可观察输出”。（依据：grep 结果 + 用户最新纠正）
- [高置信] 在用户当前边界下，`persistMark(...)` 不应再被视为“有点 legacy smell”，而应视为测试边界错误；因为它直接把旧设计里的 mark 持久节点当作输入入口。（依据：用户原话“db现在不会记录mark节点，只会记录a~b有什么样的压缩内容”）
- [高置信] “不能为了让代码过测试而保留旧设计语义”是本次 continuation 最重要的 framing，未来代理如果再回到“先让现有实现过，再慢慢收口”的思路，会再次偏离用户真实目标。（依据：用户原话“为什么test要去兼容代码？兼容了代码那代码还能跑吗”）
- [中置信] 不是所有内部观察面都要删掉。用户允许查内部表与 mitmproxy 包，因此可以保留一部分内部状态验证，但前提是它们验证的是新设计下的派生结果，如 committed replacement、executionMode、transport request、lock lifecycle，而不是 durable mark node 本身。（依据：用户原话“查内部表也可以，查mitmproxy包也可以”）
- [中置信] 下一位代理很可能需要接受这样一个现实：如果按照用户要求把测试完全切到新设计入口，部分实现大概率会立刻红，因为当前 scheduler / batch-freeze / runner seam 仍显著依赖 `listMarks` / `persistMark`。这不是测试问题，而是设计落地过程中本该暴露的实现差距。（依据：`src/runtime/chat-params-scheduler.ts:134-165`, `src/marks/batch-freeze.ts:74-103`）

## 相关上下文入口

- `DESIGN.md` — 权威设计契约，重点看 `15.2-15.18`、`3.4-3.9`、`14.24`；这里定义了 replay-first、mode/allowDelete、reminder cadence 等核心语义。
- `src/replay/mark-replay.ts` — 当前实现里最接近新设计语义的模块，体现了 history replay、coverage tree、invalid overlap error。
- `src/projection/projection-builder.ts` — 当前 projection 如何消费 replay 结果、result group、reminder。
- `src/tools/compression-mark.ts` — 仍保留 `persistMark(...)` 写入路径，是新设计与旧实现 seam 冲突的关键入口。
- `src/runtime/chat-params-scheduler.ts` — 当前 scheduler 仍使用 `store.listMarks({ status: "active" })` 作为 readiness 入口，说明实现尚未纯 replay-first。
- `src/marks/batch-freeze.ts` — 当前 batch freeze 仍冻结 `listMarks({ status: "active" })` 的结果，而不是 transcript replay 派生集合。
- `tests/cutover/compression-mark-contract.test.ts` — 已做过第一轮迁移，但仍含 `persistMark(...)` setup，是继续切换公共输入入口的重要样本。
- `tests/cutover/scheduler-live-path.test.ts` — 目前对 scheduler 行为验证较强，但仍大量读取 store 内部结果；后续要判断哪些内部断言仍符合“新设计下的派生结果”。
- `tests/e2e/plugin-loading-and-compaction.test.ts` — 当前最大、最复杂的 e2e 样本；既有通过 `compression_mark` 走公共入口的部分，也有仍用 `persistMark(...)` 搭场景的部分。
- `tests/e2e/plugin-loading-and-projection.test.ts` — 适合作为“公共输入 → projection 输出”的黑盒测试重构模板。
- `tests/e2e/allow-delete-delete-style.test.ts` — 当前 delete-style e2e 仍通过 `persistMark(...)` 造场景，应考虑改成通过公共 tool seam 或直接重写。
- `tests/compaction/compaction-runner.test.ts` — 当前大量通过 `seedKeepMark/seedDeleteMark`（内部还是 `persistMark`）搭输入，是典型需要重写的问题文件。
- `tests/runtime/send-entry-wait.test.ts` 与 `tests/marks/batch-freeze.test.ts` — 目前都通过 `persistMark` 构造 active mark，再验证 lock/batch 行为；后续需要判断是否保留为实现级测试，还是改成公共 seam 驱动。
- `tests/compaction/compaction-input.test.ts` — 目前仍通过 `persistMark` 造输入，但它是否应该保留为低层实现测试、还是整体重写，需要下一位继续判断。

## 项目相关概要

- 这是一个 OpenCode 插件仓库，目标是做 context compression。设计上强调 canonical host history 为真相源，projection 决定模型可见消息，后台 compaction 通过 scheduler/runner 执行，replacement 通过 hook 投影生效。
- 当前项目处于“设计已前移、实现仍混合”的阶段：projection/replay 比较接近新设计，tool/scheduler/batch/runner 侧仍保留旧持久化 seam。
- 因此测试重构不是孤立工作。只要测试真正切到新设计入口，就很可能把实现缺口直接打出来；这是预期结果，不应被当成测试写坏了。
- 用户现在要求的不是“让现有实现继续绿”，而是“让测试首先定义新 design 的落点”。

## 约束与边界

- 这是一次**破坏性更改**，不需要兼容旧测试思路，也不需要保留旧设计 seam。（来源：用户原话“我们做的是破坏性更改”）
- 可以检查内部表、内部状态、日志、mitmproxy 包等，但这些观察面只能用于验证**新设计下的派生结果**，不能回退到“mark 节点持久化就是真相”。（来源：用户原话“查内部表也可以…但不允许与旧设计搭上一点边”）
- 不要再把“减少内部检查”误当成目标；真正的目标是“输入边界正确，语义边界正确”。
- 不要再把 `persistMark(...)` 当作可接受的中间妥协入口。按用户最新标准，它属于旧设计入口。
- 继续修改时，不要为了保持测试通过而保留旧设计下的术语、setup、断言或 fixture。

## 本轮明确避免事项

- 不要再把任务 framing 成“让 test 对齐代码”或“为了现有实现先做兼容性收口”。（来源：用户多次纠正）
- 不要再把“是否查内部表”当成核心争议点；用户真正反对的是“通过旧设计 seam 搭场景”。
- 不要再把 `persistMark(...)` 叫做“只是有点 legacy smell”。在用户现在的约束下，它应被视为错误入口。
- 不要再给出偏流程化但概念上割裂的双计划产物，例如把“删改清单”和“改写顺序”拆成两个彼此重复的任务；用户已明确指出这种拆法不自然。
- 不要把尚未切掉 `persistMark(...)` 的测试包装成“已经完全落实新 design”。目前只能说已做过一轮迁移，但边界仍未彻底收口。

## 缺失信息 / 待确认输入

- 还没有完成“哪些现有测试保留为实现级验证、哪些整文件重写”的最终判定。当前已经明确 `tests/marks/mark-persistence.test.ts` 删除，但 runner/batch/e2e/cutover 各文件尚未完成第二轮重构。
- 还缺一套统一的 transcript-first / tool-first fixture 帮助函数。如果没有这套帮助函数，后续很容易在多个文件里重复发明半旧半新的 setup。
- 还没有确认用户是否接受“部分实现级低层测试（例如 compaction input / runner）仍可存在，只要输入入口不再是旧 design seam”。用户当前强调的是“最终目的是落实新design”，但没有逐文件明确哪些低层实现测试仍被接受。
- 还没有完成重跑全量测试后的第二轮验证，因为在用户进一步纠正边界后，工作方向被重新收敛到了“删/重写而不是继续清理小味道”。

## 风险与未决问题

- 最大风险是：如果完全按用户要求切掉 `persistMark(...)` 作为测试入口，当前实现的 `scheduler`、`batch-freeze`、`runner` 很可能会直接暴露设计落地缺口，因为这些模块仍以 `listMarks` / persisted marks 为运行前提。（依据：`src/runtime/chat-params-scheduler.ts`, `src/marks/batch-freeze.ts`）
- 另一风险是把“可以查内部表”误解成“可以继续以内部表为主输入/主真相”。用户当前允许内部观察面，但不允许旧设计边界回流。
- `tests/e2e/plugin-loading-and-compaction.test.ts` 与 `tests/e2e/plugin-loading-and-projection.test.ts` 规模较大，混合了公共 tool seam、内部 store setup、DB 查询、transport 验证。继续修改时，如果不先明确哪些测试应该整文件重写、哪些应该局部保留，容易再度做成半新半旧。
- `tests/compaction/compaction-runner.test.ts` 与 `tests/compaction/compaction-input.test.ts` 的定位需要特别小心：如果把它们保留为“内部模块测试”，仍需确保输入语义不再依赖旧设计；如果做不到，就应直接重写。
- 当前已经删除了 `tests/marks/mark-persistence.test.ts`。未来代理若从未跟踪 git diff 就继续跑旧命令，可能会把“文件缺失”误当成意外；其实这是本轮有意为之的破坏性切换一部分。
