# 下一步上下文：single-session-real-host-compression-mark-gap

日期：2026-04-07

## 核心目标

在严格的单 agent / 单 fresh session 真实宿主调试前提下，弄清 `opencode-context-compression` 插件为什么会让模型看见并尝试调用 `compression_mark`，却没有在 repo-owned artifacts 中形成 `tool.execute.before`、tool 结果消息、mark sidecar 行或 result group 提交，从而把问题收敛到“真实工具调用到底卡在哪一层”。

## 用户用意猜测

- [高置信] 用户当前真正关心的是“先把真实宿主里的关键链路因果关系说清楚”，而不是马上改代码，因为他已经明确要求：如果要改，必须先说明问题是什么、与 design 哪里不匹配。（依据：用户原话“但如果你要改什么东西，需要先问我。先说明出现了什么问题，与design哪里不匹配”）
- [高置信] 用户已经不再信任“自动化已验证”这种说法，希望剩余判断全部以真实宿主会话和真实 artifacts 为准。（依据：用户原话“事实证明自动化不可靠。全部真实测试！”）
- [高置信] 用户明确纠正了本轮一个关键方法错误：不允许多个 agent 共享同一个 session，后续联调必须保证 session ownership 清晰，否则锁和 artifact 判断会被测试方法本身污染。（依据：用户原话“让一个agent但跑一个session吧，如果一定要多agent，就让他们各自开，不要提供给他们id”）
- [高置信] 用户认为“任何时候都不看完整 design 就执行”是方向性错误，因此下一位实现侧 agent 必须把完整 `DESIGN.md` 作为硬前置，而不是只看旧 next-plan 摘要。（依据：用户原话“所以不看design执行不是纯傻吗？”）

## 已确认事实

- 当前 build-first 路径已经稳定：真实宿主测试配置 `.tmp/opencode.context-compression.test.jsonc` 加载的是 `dist/index.js`，不是 `src/index.ts`。（来源：`.tmp/opencode.context-compression.test.jsonc`）
- `runtime-events.jsonl` 与 `messages.transform` 的 `.in/.out.json` 真实写线已经补完，并通过本地 build + 全量测试 + 一轮真实宿主样本验证。（来源：`src/runtime/runtime-artifacts.ts`、`src/runtime/plugin-hooks.ts`、`src/runtime/default-plugin-services.ts`、`tests/e2e/runtime/shipped-runtime-regressions.test.ts`、本轮 live artifacts）
- 在 fresh 单 session 真实宿主调试中，唯一使用的新 session 是 `ses_297fa1d66ffe5wy9doj2Dlu5ST`。（来源：single-session live debug 子 agent 历史）
- 该 session 的插件确实 active：repo-owned `logs/runtime-events.jsonl`、`logs/seam-observation.jsonl`、`logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.{in,out}.json`、`state/ses_297fa1d66ffe5wy9doj2Dlu5ST.db` 均已出现。（来源：single-session live debug 子 agent 历史）
- 该 session 中实际发送过两条 prompt：
  - 一条只要求模型返回它当前可见的 tools 与 visible message ids；
  - 一条强制要求调用 `compression_mark` 一次，并给出 JSON 输入。 （来源：`logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.in.json`）
- 在该 session 的 `.in.json` 中，模型 reasoning 确实出现了 `<invoke name="compression_mark">...`，说明 `compression_mark` 对模型是可见的。（来源：`logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.in.json`）
- 但同一 session 没有任何真实执行证据：
  - `logs/seam-observation.jsonl` 中没有该 session 的 `tool.execute.before`；
  - `logs/runtime-events.jsonl` 中没有 `tool.execute.before` / `compression_mark` 相关事件；
  - `state/ses_297fa1d66ffe5wy9doj2Dlu5ST.db` 的 `result_groups` 为空；
  - `logs/debug-snapshots/...out.json` 只看到普通 projected text messages，没有 tool message / tool result。（来源：single-session live debug 子 agent 历史）
- 这次强制调用 prompt 使用的 target id 形状是宿主 `msg_*`，不是 projection 后的 visible id；例如 `msg_d6805e2e1001xlpfSt9wajp5HW` 与 `msg_d6805e32300101eNfukAEEUjhG`。（来源：single-session live debug 子 agent 历史）
- 当前设计与实现里，`compression_mark` 契约要求的是 `target.startVisibleMessageID` / `endVisibleMessageID`，也就是 projection 后的 visible id，而不是宿主原始 `info.id`。（来源：`DESIGN.md`、`src/history/history-replay-reader.ts`、`src/runtime/session-history.ts`、`src/projection/policy-engine.ts`）
- 真实出现过 `database is locked`，并且证据落在真实插件活跃会话 `ses_298289708ffewTMCkN9UCqmMuG` 上；该错误曾出现在 debug snapshot 的 assistant error 对象中。（来源：`logs/debug-snapshots/ses_298289708ffewTMCkN9UCqmMuG.in.json`，以及 lock 子 agent 历史）
- 同一会话的锁现象与 design 里的 repo-owned compaction lock 不一致：当 `database is locked` 出现时，没有 `locks/` 目录，`runtime-events.jsonl` 也一直是 `no active compaction lock`、`activeCompactionLock:false`、`pendingMarkCount:0`。（来源：`logs/runtime-events.jsonl`、lock 子 agent 历史）

## 推断与判断

- [高置信] 当前最需要纠正的不是“模型看不到工具”，而是“模型尝试调用工具后，为何没有进入真实 tool seam”。因为单 session fresh run 已经证明 `compression_mark` 对模型可见。（依据：`logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.in.json` 中的 `<invoke name="compression_mark">`）
- [高置信] 这次 single-session run 还不能作为“给对参数后仍然执行失败”的最终证明，因为强制调用 prompt 里用错了 ID 类型：给的是宿主 `msg_*`，而不是 visible id。这会污染对工具执行失败根因的判断。（依据：fresh session prompt 文本 + `DESIGN.md` / current code 的 visible ID 契约）
- [高置信] 当前 design 不匹配点已经从“mark/replay 或 compaction 语义错误”前移到“真实 tool call 是否真正进入插件执行面”。在拿到一次使用正确 visible id 的真实 tool execution artifact 前，继续扩散去谈 pending marks、result groups、reminder cadence 都会偏早。（依据：当前所有 live artifact 都停在 tool seam 之前）
- [中置信] `database is locked` 更像 SQLite/WAL 访问冲突，而不是 repo-owned compaction lock 生命周期正常工作，因为锁出现时完全没有 `locks/<session>.lock` 证据，也没有 activeCompactionLock metadata。（依据：lock 子 agent 历史 + `runtime-events.jsonl`）
- [中置信] 本轮一个重要教训不是代码 bug，而是调度方法 bug：如果多个 agent 共享一个 session 或 owner 在 agent 运行时去探测同一个 DB，会显著污染锁判断与 artifact 时序。（依据：用户纠正 + 本轮并行 session 复用导致的判断噪音）

## 相关上下文入口

- `DESIGN.md` — 当前最关键的是重新确认 `compression_mark` 输入必须使用 visible id，以及 repo-owned lock / sidecar / reminder / projection 的权威语义。
- `.sisyphus/notepads/tutorials/2026-04-07_design-first-single-session-live-debug.md` — 本轮沉淀出来的 live-debug 调试纪律：design-first、single-agent/single-session、artifact truth、tool visible ≠ tool executed。
- `logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.in.json` — fresh 单 session 里模型看到 `compression_mark` 并尝试 `<invoke ...>` 的直接证据。
- `logs/debug-snapshots/ses_297fa1d66ffe5wy9doj2Dlu5ST.out.json` — 同一 session 的 projection 输出，只含普通 projected text messages，无 tool result。
- `logs/runtime-events.jsonl` — 看该 fresh session 是否只有 `chat.params` / `messages.transform`，以及旧 session `ses_298289708ffewTMCkN9UCqmMuG` 的锁相关 metadata 是否一直 `no active compaction lock`。
- `logs/seam-observation.jsonl` — 核对 fresh session 是否真的缺失 `tool.execute.before`。
- `state/ses_297fa1d66ffe5wy9doj2Dlu5ST.db` — 核对 fresh session 是否只有 visible_sequence_allocations 而无 result_groups。
- `state/ses_298289708ffewTMCkN9UCqmMuG.db` 及其 debug snapshots — 当前真实 `database is locked` 现象的唯一高价值样本。
- `src/runtime/plugin-hooks.ts` — 当前 `tool.execute.before`、`messages.transform`、`chat.params` 三条 live hook 的真实入口。
- `src/runtime/runtime-artifacts.ts` — `runtime-events.jsonl` 与 `.in/.out.json` 当前如何写出。
- `src/runtime/default-plugin-services.ts` — shipped runtime path 当前如何接入 artifact recorder 与 default seam services。
- `src/runtime/session-history.ts` / `src/history/history-replay-reader.ts` — 当前 `compression_mark` 的 replay 语义入口，帮助下一位区分 visible id 与宿主 `msg_*`。
- `src/projection/policy-engine.ts` / `src/projection/projection-builder.ts` / `src/projection/rendering.ts` — visible id 分配、projection 输出与 reminder/result-group 渲染入口。

## 项目相关概要

- 这是一个 OpenCode server plugin，当前真实宿主运行面围绕三个 seam：`chat.params`、`experimental.chat.messages.transform`、`tool.execute.before`。
- 真实宿主下已经证明的层次包括：插件 active、runtime/seam/snapshot/state artifacts 会出现、same-session accumulation 可发生、visible ids 会稳定写入 sidecar 与 projection 文本。
- 当前还没有在真实宿主里证明的层次包括：`compression_mark` 真正执行、mark replay 真正建立、result_groups / fragments 提交、repo-owned compaction lock 生命周期、reminder soft/hard 触发。
- `compression_mark` 的正确目标引用体系不是宿主 `msg_*`，而是插件投影给模型的 visible id；这是当前继续 live debug 前必须先纠正的概念边界。

## 约束与边界

- 后续若继续真实宿主联调，必须严格执行：**一个联调 agent 只跑一个 fresh session**；如果并行，多个 agent 各自新开 session，绝不共享 session id。（来源：用户原话）
- 实现侧如果要改代码，必须先向用户说明“问题是什么、与 design 哪里不匹配、最小改动面在哪”，得到确认后再改。（来源：用户原话）
- 不要再把自动化测试写成“已验证”结论；当前用户已经明确要求剩余判断以真实测试为准。（来源：用户原话“事实证明自动化不可靠。全部真实测试！”）
- 不要再把 `msg_*` 当成 `compression_mark` 的 target id；后续任何 real-host prompt 若要强制工具调用，都必须先从当前 projection 输出中提取 visible ids。（来源：本轮单 session 失败教训 + `DESIGN.md`）
- 不要在 agent 运行窗口里由 owner 再去探测同一个 session DB / logs / snapshots，避免污染锁判断。（来源：本轮调度失误 + 用户纠正）

## 本轮明确避免事项

- 不要不看完整 `DESIGN.md` 就执行；用户已经明确把这视为方向性错误。（来源：用户原话）
- 不要再让多个子 agent 共享同一个真实 session；这是本轮造成噪音的重要原因。（来源：用户原话）
- 不要再把“模型 reasoning 中出现 `<invoke name=...>`”当成工具已执行；它最多只能证明工具对模型可见。（来源：本轮 fresh session artifact）
- 不要把 `database is locked` 直接写成 design 里的 compaction gate 正常工作；当前缺失 `locks/` 与 activeCompactionLock 证据。（来源：lock 子 agent 历史）
- 不要在没有拿到一次使用正确 visible id 的真实 tool execution artifact 之前，就扩散去谈 pending marks、result groups、reminder cadence 已失败。（来源：当前证据边界）

## 缺失信息 / 待确认输入

- 还缺一次**使用正确 visible id** 的 fresh 单 session 真实宿主尝试，以判断 `compression_mark` 是否会真正进入 `tool.execute.before`。
- 还缺宿主对“模型尝试了 tool call，但插件侧没有 tool seam artifact”这一层的更细粒度观察；当前 repo-owned artifacts 只能看到工具没有真正执行，不能直接说明是宿主没派发、还是插件 tool registration 与宿主协议存在错位。
- 还缺对 `database is locked` 发生时的持锁方证据，例如更细的宿主进程/SQLite 持有信息；当前只能确定它像 SQLite/WAL 锁，不像 repo-owned compaction lock。
- 还缺 reminder / soft/hard / result_groups / lock lifecycle 的真实宿主正向样本；但这些都依赖先拿到一次正确的 tool execution。

## 风险与未决问题

- 最大风险是：后续如果继续用错误的 id 体系（宿主 `msg_*` 而不是 visible id）去强迫 `compression_mark`，会反复得到“工具看起来没执行”的噪声结果，但这不等于真实协议已经失败。
- 另一未决问题是：模型虽然看到了 `compression_mark`，却没有进入 `tool.execute.before`；这可能意味着宿主 tool dispatch 与当前插件 tool exposure 之间仍有一层协议/形状不匹配。
- `database is locked` 仍是一个真实现象，但在 session ownership 被并行调试污染过一次之后，必须重新在干净的 single-session 条件下确认它是否仍然出现，才能决定是否把它当成真实实现 bug 继续推进。
- 当前用户已经明显提高了对调试纪律的要求；如果下一位继续用“多 agent 共享 session”“不先读 design”“自动化替代真实结论”的方式推进，很可能再次浪费大量上下文和时间。
