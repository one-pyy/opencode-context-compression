# 下一步上下文：real-host-full-functionality-debug-continuation

日期：2026-04-07

## 核心目标

在已经修通真实宿主插件激活路径的前提下，继续用 **单 agent / 单 fresh session / artifact truth only** 的方式，把 `opencode-context-compression` 的各个关键功能点按依赖顺序逐层打通：从 `compression_mark` 真正进入工具执行面开始，逐步推进到 mark replay、scheduler token/readiness、result_groups / fragments 提交、reminder soft/hard、以及 repo-owned compaction lock 生命周期，而不是再把问题混成“插件没加载”或“模型没看见工具”。

## 用户用意猜测

- [高置信] 用户当前要的不是泛泛“再看看”，而是把真实宿主里剩下的所有功能点继续调到底，并且每一步都要有明确 artifact 证据。
- [高置信] 用户已经明确要求：代码与调查由主线程完成，agent 只用于真实测试。因此下一位执行者不得再把代码判断或代码改动委派出去。
- [高置信] 用户不接受“自动化已验证”替代真实结论；自动化在这里只能作为局部护栏，不能替代 real-host artifacts。
- [高置信] 用户仍然要求：如果要进一步改代码，必须先说清楚“问题是什么、与 design 哪条不匹配、最小改动面在哪”。

## 已确认事实

- 当前真实宿主 build-first 入口已经稳定：插件入口应使用 `dist/index.js`，不是 `src/index.ts`。（来源：`.tmp/opencode.context-compression.test.jsonc`、`build-first-entry.test.ts`）
- 当前真实宿主隔离配置的**正确激活方法**已经确认：不能依赖 `OPENCODE_CONFIG_PATH`；在这台宿主上必须使用 `XDG_CONFIG_HOME=<sandbox-root>` 并在 `<sandbox-root>/opencode/opencode.jsonc` 中声明插件，然后先用 `opencode debug config` 确认 `plugin` / `plugin_origins`。（来源：本轮 `opencode debug config` 实测）
- 使用错误的激活方式时，fresh session `ses_297c4f158ffe2fizkKHUvH0uO5` 虽然存在，但 repo-owned `runtime-events.jsonl`、`seam-observation.jsonl`、debug snapshots、state DB 全部缺失；该样本不能再被拿来证明业务逻辑失败。（来源：本轮错误激活样本）
- 使用正确的 `XDG_CONFIG_HOME` sandbox 激活后，fresh session `ses_297aaa52fffePzbW8RF2ZlPT9s` 已真实产出：
  - `logs/runtime-events.jsonl`
  - `logs/seam-observation.jsonl`
  - `logs/debug-snapshots/ses_297aaa52fffePzbW8RF2ZlPT9s.in.json`
  - `logs/debug-snapshots/ses_297aaa52fffePzbW8RF2ZlPT9s.out.json`
  - `state/ses_297aaa52fffePzbW8RF2ZlPT9s.db`
  这已经证明插件在真实宿主里真的加载、`messages.transform` seam 真的运行、`tool.execute.before` seam 真的运行、sidecar DB 真的创建。（来源：本轮正确激活样本）
- 新加的 runtime debug 日志已在真实宿主落地：
  - `runtime-events.jsonl` 的 `experimental.chat.messages.transform completed` payload 已包含 `projectionDebug`
  - `runtime-events.jsonl` 的 `tool.execute.before completed` payload 已包含 `gateDecision`
  （来源：`logs/runtime-events.jsonl` for `ses_297aaa52fffePzbW8RF2ZlPT9s`）
- `ses_297aaa52fffePzbW8RF2ZlPT9s` 中真实发生的是普通 `bash` 工具进入 `tool.execute.before`，其 `gateDecision` 为 `{ lane: "passthrough", blocked: false }`；这说明普通工具 seam 是活的，但还不能证明 `compression_mark` 已进入真实 seam。（来源：`logs/runtime-events.jsonl` line 5、`logs/seam-observation.jsonl` line 4）
- 当前真实宿主里仍未拿到一次 `compression_mark` 真正进入 `tool.execute.before` 的 repo-owned artifact，也未拿到 tool result、accepted/rejected mark replay、result_groups / fragments 提交样本。（来源：当前所有 real-host samples）
- `compression_mark` 的输入契约仍然是 projection visible ids，而不是宿主 `msg_*`。（来源：`DESIGN.md`、当前实现、旧错误样本教训）
- `database is locked` 仍是一个独立待查现象，但当前没有证据把它写成 repo-owned compaction lock 的正常生命周期。（来源：旧 live sample + `runtime-events` metadata）

## 推断与判断

- [高置信] 当前第一优先级已经不是“插件是否加载”，而是“`compression_mark` 为什么还没在正确激活路径下被真实宿主派发进 tool seam”。加载层已经被修通。
- [高置信] 后续所有 reminder / scheduler / result_groups / lock lifecycle 的真实宿主验证，都依赖先拿到一次 `compression_mark` 真实执行样本；否则继续谈这些能力是否失败会再次越层。
- [高置信] 现在最有价值的真实宿主 prompt 不是“让模型解释系统”，而是一个能让模型在当前 visible world 中**明确使用 visible ids 调用 `compression_mark`** 的任务；并且必须避免让模型绕去调用别的工具或做 repo 调查。
- [中置信] 如果正确 visible ids + 正确激活路径下，`compression_mark` 仍然没有进入 `tool.execute.before`，那问题边界会进一步收敛到：宿主对这个工具的暴露/协议、tool availability surface、或模型实际 tool dispatch 行为，而不是 projection / sidecar / scheduler。
- [中置信] 如果 `compression_mark` 终于进入 `tool.execute.before`，那么靠当前已落地的 `projectionDebug` / `gateDecision` / snapshots / DB，就足以把后续问题切分为“tool accepted/rejected → replay 是否建立 → scheduler token state → result_group 是否提交 → reminder / lock 是否进入下一层”。

## 下一轮建议调试顺序（必须按依赖推进）

1. **真实 `compression_mark` seam 进入验证**
   - 新开 fresh session
   - 先确认插件 active（runtime/seam/snapshot/db artifact 出现）
   - 再用当前 `.out.json` 中的 visible ids 设计 prompt，要求模型调用一次 `compression_mark`
   - 只回答：有没有 `tool.execute.before`、有没有 tool result、`projectionDebug.compressionMarkToolCalls` 是否变化

2. **tool result → replay 验证**
   - 若 `compression_mark` 真进了 seam，继续看：
     - `runtime-events.jsonl` 的 `projectionDebug.compressionMarkToolCalls`
     - `projectionDebug.replayedMarkIntents`
     - `projectionDebug.activeMarkTree`
   - 目标是区分：tool 调用了但被 reject/invalid，还是 accepted 且 replay 建立了 mark intent

3. **scheduler/readiness 验证**
   - 一旦 accepted mark 出现，观察 `chat.params` metadata：
     - `pendingMarkCount`
     - `reason`
     - `activeCompactionLock`
   - 同时结合 `projectionDebug.uncompressedMarkedTokenCount`
   - 目标是证明 scheduler 是否开始把 mark 当成待处理对象，而不是继续停在 0

4. **result_groups / fragments 提交验证**
   - 若 mark replay 正常、readiness 达到阈值或具备触发条件，检查：
     - `state/<session>.db` 的 `result_groups`
     - `state/<session>.db` 的 `result_fragments`
     - `projectionDebug.resultGroups`
   - 目标是确认 compaction/delete-style 结果是否真实落盘并在 projection 中接管原范围

5. **reminder soft/hard 验证**
   - 在 `compression_mark` 主链已经通的前提下，再通过多轮读取/积累验证：
     - `projectionDebug.totalCompressibleTokenCount`
     - `projectionDebug.reminders`
     - `.out.json` 中的 reminder 文本和位置
   - 目标是区分“阈值没到”与“提醒能力失效”

6. **repo-owned compaction lock 生命周期验证**
   - 只在已有 compaction 真的开始之后，观察：
     - `locks/<session>.lock`
     - `chat.params.activeCompactionLock`
     - `messages.transform gate` payload
   - 目标是把 design 里的 compaction gate 与 SQLite/WAL 锁彻底分开

7. **`database is locked` 独立复核**
   - 仅在单 agent / 单 session / 不共享 DB 探测的干净条件下复现
   - 若再出现，要求同时记录：`locks/`、`runtime-events` metadata、宿主错误对象、sidecar 操作时间窗
   - 目标是判定它到底是 sidecar 访问竞争，还是调试方法噪音

## 相关上下文入口

- `DESIGN.md` — 当前权威设计契约，尤其是 visible ids、tool semantics、replay、scheduler、reminder、lock。
- `.sisyphus/notepads/tutorials/2026-04-07_design-first-single-session-live-debug.md` — 本轮已经更新过的长期教程，包含 `XDG_CONFIG_HOME` 激活事实、artifact truth、以及已修通/未修通的层次边界。
- `docs/agent-live-test-guide-with-mitmproxy.zh.md` — 当前真实宿主测试步骤，已补充这台机器上应使用 `XDG_CONFIG_HOME` 激活隔离配置。
- `logs/runtime-events.jsonl` — 当前正确激活样本 `ses_297aaa52fffePzbW8RF2ZlPT9s` 已证明 `projectionDebug` 与 `gateDecision` 真实落地。
- `logs/seam-observation.jsonl` — 当前正确激活样本已证明 `tool.execute.before` seam 对普通工具是活的。
- `logs/debug-snapshots/ses_297aaa52fffePzbW8RF2ZlPT9s.{in,out}.json` — 当前真实宿主 projection 输出已可用来提 visible ids 与核对 plugin-owned projection shape。
- `state/ses_297aaa52fffePzbW8RF2ZlPT9s.db` — 当前真实宿主 sidecar 成功样本，至少已证明 schema 与 visible sequence allocations 正常。
- `src/runtime/plugin-hooks.ts` — `messages.transform completed` 与 `tool.execute.before completed` 的 live runtime event 入口。
- `src/runtime/messages-transform.ts` — `projectionDebug` 的汇总结构与字段定义。
- `src/runtime/session-history.ts` / `src/history/history-replay-reader.ts` — `compression_mark` replay、accepted/rejected/invalid 调试分类入口。

## 约束与边界

- 继续真实宿主联调时，必须严格执行：**一个联调 agent 只跑一个 fresh session**；如果并行，多个 agent 各自新开 session，绝不共享 session id。
- 代码与调查由主线程完成；agent 只用于真实测试执行，不用于代码改动或代码判断。
- 不要再把自动化测试写成“真实已验证”结论；自动化只能作为护栏。
- 不要再把 `msg_*` 当成 `compression_mark` 的 target id；后续任何 real-host prompt 若要强制工具调用，都必须先从当前 projection 输出中提取 visible ids。
- 不要在 agent 运行窗口里由 owner 再去探测同一个 session DB / logs / snapshots，避免污染锁判断。
- 若下一步要改代码，必须先向用户说明：问题是什么、与 design 哪条不匹配、最小改动面在哪。

## 本轮明确避免事项

- 不要再用 `OPENCODE_CONFIG_PATH` 当成这台宿主上的隔离配置切换手段；它已经被证明会制造“session 存在但插件没加载”的假样本。
- 不要在没有先跑 `opencode debug config` 确认 `plugin_origins` 前就开始 real-host run。
- 不要再把“普通工具进入 `tool.execute.before`”误当成 `compression_mark` 也已经打通。
- 不要在没有拿到真实 `compression_mark` seam 证据前，直接扩散去判 reminder、result_groups、lock lifecycle 已失败。
- 不要把 `database is locked` 直接写成 design 里的 compaction gate 正常工作。

## 缺失信息 / 待确认输入

- 还缺一次在**正确激活路径 + 正确 visible ids** 条件下的 fresh 单 session 真实宿主样本，以判断 `compression_mark` 是否真正进入 `tool.execute.before`。
- 还缺一次真实 tool result 样本，用于判断 `compressionMarkToolCalls` 会在 real-host 下如何从 `0` 变化到 accepted/rejected/invalid。
- 还缺 accepted mark 出现后的 scheduler/readiness 样本，用于确认 `pendingMarkCount` / `uncompressedMarkedTokenCount` 是否开始变化。
- 还缺 result_groups / fragments 的真实宿主正向提交样本。
- 还缺 reminder soft/hard 与 lock lifecycle 的真实宿主正向样本。

## 风险与未决问题

- 最大风险是：如果下一位执行者忘了先验证 `plugin_origins`，又会把“插件未加载”误判成“业务能力失败”。
- 另一未决问题是：在插件真实 active 之后，`compression_mark` 是否会继续卡在模型/宿主 tool dispatch 这一层，而不是插件内部；这需要新的正确 prompt 样本来切断。
- `database is locked` 仍然是待确认现象，但必须在不污染 session 证据面的干净条件下重新判断。
- 用户对调试纪律要求已经很高；如果下一位继续混用自动化结论、共享 session、或不先读 design/tutorial，很可能再次浪费大量上下文和时间。
