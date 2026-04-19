# 下一步上下文：projection-envelope-preservation

日期：2026-04-19

## 核心目标

让 `experimental.chat.messages.transform` 在保留当前 replay / projection / mark-tree / result-group 语义能力的同时，不再通过“全量重造 envelope”破坏原始消息保真度；未被替换的原消息应尽量保持原始 `info`、`metadata`、part-level metadata 与 part 结构，仅对确实需要变化的正文、可见 ID、synthetic 注入与 suppress 结果做最小改写。

## 用户用意猜测

- [高置信] 用户真正关心的是架构是否根本性错误，而不是继续修补单点 bug；理由是用户连续追问 `reasoning` 误入正文、token 统计异常、metadata 被吃掉，并明确质疑“为什么是重新造，而不是原本的基础上改”。
- [高置信] 用户希望下一阶段优先得到“问题归因 + 重构代价 + 初步重构方向”，而不是直接开改；理由是本轮明确触发 `/next-plan`，并附带“指出问题，分析重构的难度、破坏性，并给出初步方案”。
- [中置信] 用户仍希望保留压缩投影体系本身（mark / result-group / reminder / visible ID），但不接受当前输出层牺牲原始消息保真度的做法；依据是用户批评的是“重造 envelope 导致信息丢失”，不是否定压缩能力本身。

## 已确认事实

- `compression_mark` 的工具描述已被修改，新增“一次回复可多次调用以标记多个片段”与“protected 消息自动保护，无需特殊处理”的说明；当前改动位于 `src/tools/compression-mark/tool.ts`。（来源：本轮已修改 `src/tools/compression-mark/tool.ts`）
- 当前系统不会把“独立重放出的 `compression_mark` synthetic tool message”长期保留到结果组生效后，但原始宿主消息中的内嵌 `tool` part 未必一并消失。（来源：`src/runtime/session-history.ts`、`src/history/history-replay-reader.ts`、`src/projection/rendering.ts`）
- `reasoning` part 在宿主历史读取时被保留进入 canonical history。（来源：`src/runtime/session-history.ts:108`）
- replay 阶段的 `readCanonicalMessageText()` 会把 `text` 与 `reasoning` 一起拼进 `contentText`。（来源：`src/history/history-replay-reader.ts:199`）
- `contentText` 随后被用于 canonical 消息渲染，并在投影输出时重新 prepend visible ID。（来源：`src/projection/rendering.ts:228`）
- `messages.transform` 输出时，不是透明透传原消息，而是重新构造新的 envelope `info`；新消息固定带 `agent: "atlas"` 与 `modelID: "projection-replay"`。（来源：`src/runtime/messages-transform.ts:283`）
- `messages.transform` 对已有 text part 的 canonical 消息，会把首个 text part 改写成 `message.contentText`；若没有 text part，则插入 synthetic text shell。（来源：`src/runtime/messages-transform.ts:210`）
- 因为 replay 先 `join("\n")`、再做前缀清洗、最后 `trim()`，存在“空 reasoning 在前导致开头 visible ID 未被清洗”的漏网情况；已在 debug snapshot 中观察到双 visible ID 文本。（来源：`src/history/history-replay-reader.ts:207`、`logs/debug-snapshots/ses_25c28037cffe1tjTkqlT2b1ysy.in.json`、`logs/debug-snapshots/ses_25c28037cffe1tjTkqlT2b1ysy.out.json`）
- token 估算目前把 `reasoning` 当正文一起计入。（来源：`src/token-estimation.ts:41`）
- compaction transport 的 plugin client 目前会把 LLM 返回中的 `text` 与 `reasoning` 一并拼成 `contentText`。（来源：`src/compaction/transport/plugin-client.ts:161`）
- 宿主原始 part 上的 `metadata`、`time`、part 原始 `id`、原始 `sessionID` 等字段，在 canonical 化时没有被完整保留；`CanonicalHostMessagePart` 只保留了少量字段。（来源：`src/runtime/session-history.ts:100`、`src/history/history-replay-reader.ts:9`）
- 用户已明确指出两点当前行为“不该成立”：`reasoning` 不该进入正文、不该计入计算；`in` 里的 metadata 被吃掉。（来源：用户原话）
- 本轮尚未执行真正的 `compression_mark` 调用；用户表达“先 mark 一波”，但没有给出起止可见消息 ID，因此没有实际 mark 动作落地。（来源：用户原话 + 本轮未调用 `compression_mark`）

## 推断与判断

- [高置信] 当前主要架构缺陷不在 replay / policy / mark-tree 语义层，而在输出层采用“全量重建 envelope”而非“原消息为底的最小 patch”。（依据：`src/runtime/messages-transform.ts:198` 的重建逻辑 + metadata/agent/model 被替换的现象）
- [高置信] `reasoning` 污染正文、双 visible ID、metadata 丢失，本质上是同一种设计后果：把中间语义模型既当作策略输入，又当作最终消息输出真相源，而这个中间模型本身是有损的。（依据：`src/history/history-replay-reader.ts`、`src/runtime/messages-transform.ts`、debug snapshot 现象）
- [高置信] 如果继续沿用“全量重建 envelope”，后续即使逐项补拷贝 metadata，也会不断遇到未建模字段、provider 特定字段、part 特定字段被遗漏的问题；这不是一次性 copy list 能彻底解决的问题。（依据：当前 `CanonicalHostMessagePart` 与输出 envelope 均为裁剪版）
- [中置信] replay / policy / result-group 语义层大体可保留，真正需要重构的是“projection 输出如何回写为 host-visible envelopes”的最后一公里。（依据：目前大多数定位问题都集中在 `history-replay-reader` 与 `messages-transform`）
- [中置信] `reasoning` 是否应在所有子流程都完全忽略，仍需细分；对用户主模型 prompt 与 token/reminder 路径应排除几乎已成共识，但 compaction 子模型输出抽取是否也要完全排除，尚未得到用户明确确认。（依据：用户当前批评聚焦主消息链路；`src/compaction/transport/plugin-client.ts` 仍是单独路径）
- [中置信] 重构难度为中高；不是因为算法复杂，而是因为当前输出层已经把“重建 envelope”当成默认能力，改成“原消息保真 + 最小 patch”会波及调试快照、测试基线、synthetic 消息生成与 suppression 渲染方式。（依据：`src/runtime/messages-transform.ts`、`src/runtime/runtime-artifacts.ts`、相关 e2e snapshot/test）
- [高置信] 破坏性主要体现在测试与观测，而非核心压缩语义；如果语义层保持不动，真正高风险的是消息形状兼容性、宿主对 parts 的容忍度、以及 debug snapshot 基线整体变化。（依据：用户发现的问题集中在 envelope 输出形状，不是 mark/result-group 算法结果本身）
- [高置信] 初步方案应倾向“语义层保留、输出层改造”：继续用 replay/projection 产出“哪些消息保留、哪些 suppress、哪些 synthetic、哪些文本替换”，但把最终 envelope 生成改成以原始 host message 为底进行 patch；synthetic 消息才由系统新建。（依据：用户对“为什么不是原本基础上改”的质疑 + 当前 metadata 丢失的直接成因）

## 相关上下文入口

- `src/runtime/messages-transform.ts` — 当前最关键的输出层；查看 canonical 消息如何被重建为新 envelope，以及首个 text part 如何被改写。
- `src/history/history-replay-reader.ts` — 当前 canonical `contentText` 的形成点；查看 `reasoning` 并入、visible ID 清洗时机与 `contentText` 语义。
- `src/runtime/session-history.ts` — 原始宿主消息被裁剪成 canonical message 的位置；metadata/part 字段在这里开始丢失。
- `src/projection/rendering.ts` — canonical / result-group / reminder 如何形成 `ProjectedPromptMessage`，以及 canonical `contentText` 如何 prepend visible ID。
- `src/projection/policy-engine.ts` — `contentText` 如何参与 visibleKind 分类与 token 相关策略输入。
- `src/token-estimation.ts` — `reasoning` 当前为何进入 token 统计。
- `src/compaction/transport/plugin-client.ts` — compaction 子模型输出为何把 `reasoning` 拼进 `contentText`。
- `logs/debug-snapshots/ses_25c28037cffe1tjTkqlT2b1ysy.in.json` — 当前会话输入快照，可复盘原始 part 与 metadata 形状。
- `logs/debug-snapshots/ses_25c28037cffe1tjTkqlT2b1ysy.out.json` — 当前会话输出快照，可复盘 projection-replay 产物、双 visible ID 与 metadata 丢失后的形状。
- `tests/e2e/interfaces/visible-sequence-rendering.test.ts` — 现有关于 visible ID 清洗/重渲染的测试入口，后续很可能需要重写预期。
- `src/tools/compression-mark/tool.ts` — 本轮已修改的工具描述；与当前重构主题无直接实现关系，但属于本 session 已发生的代码改动。

## 项目相关概要

- 当前子系统采用 replay/projection 架构：先从宿主 session history 读消息，再生成 `ReplayedHistory`，再经 `PolicyEngine`、mark tree、result-group repository、reminder service 形成 `ProjectedMessageSet`，最后再投回 `messages.transform` 输出。
- 语义层当前围绕 `contentText` 运转：分类、token 估算、visible ID 渲染、压缩 transcript 构造都共享这一字段。
- 输出层当前不是“在原消息上改”，而是把 `ProjectedPromptMessage` 重新 materialize 成新的 transform envelopes；这使得所有未进入投影模型的字段默认丢失。
- synthetic reminder 与 result-group replacement 本身需要系统新造消息；但 canonical 原消息未必需要被同样重建。当前实现把两者混成了一套统一的“全新 envelope 构造”路径。
- `reasoning` 在当前系统里被同时视为“part 级结构”和“正文文本来源”，这是许多异常的共同上游。

## 约束与边界

- 用户当前关注点是架构缺陷与重构代价，不是立即提交大范围实现变更。
- 不应重新辩论“是否需要压缩投影系统”这一大方向；当前被质疑的是输出层保真策略，而不是 mark/result-group/reminder 能力本身。
- 用户已经明确不接受把 `reasoning` 继续当正文或 token 输入；若后续要保留 `reasoning` 的某些用途，必须与用户可见正文链路分开。
- 任何继续沿用“全量重建 envelope”的补丁式修正，都应被视为临时缓解，而不是最终架构答案。
- 本轮没有足够的起止可见消息 ID 供实际执行 mark；后续如需 `compression_mark`，必须只使用用户已明确提供的 ID，不能自行补写或改写可见消息 ID。

## 本轮明确避免事项

- 不要再把“开头双 visible ID”误判成“正文中间引用”；用户已用快照片段纠正过这一点。
- 不要再把 `reasoning` 进入正文/计算描述成合理默认；用户已明确否定这一点。
- 不要把 metadata 丢失描述成偶发 copy 漏洞；当前更接近“架构默认丢弃未建模字段”。
- 不要给出只针对单点 bug 的小补丁结论，而忽略用户已经把问题上升到架构层的判断。
- 不要在引用消息或可能调用 `compression_mark` 时发明、改写、补全可见消息 ID；用户在本 session 开头明确要求只能复制提示中已出现的 ID。

## 缺失信息 / 待确认输入

- 还缺用户对“metadata 保真”的目标边界：是要求 canonical 原消息完全透传所有未知字段，还是只要求保留常见字段（如 `metadata`、`time`、provider 信息、part 原始 id）。这会影响重构深度。
- 还缺用户对 `reasoning` 在 compaction 子流程中的态度确认：主消息链路大概率必须排除，但子模型返回抽取是否也全部排除尚未明确。
- 还缺宿主/plugin API 对“可变更 output.messages 的字段集合”的契约确认；如果宿主会验证 envelope 形状，改成更保真的 patch 输出可能涉及兼容性验证。
- 还缺完整的相关测试清单与基线评估；目前只定位到若干核心文件与部分 tests，但尚未盘点所有依赖当前重建输出形状的用例。
- 还缺用户明确给出的 mark 目标范围，因此“先 mark 一波”尚未落地，无法把本轮讨论主动压缩出历史上下文。

## 风险与未决问题

- 如果仅把 `reasoning` 从 `contentText` 排除，但仍维持“全量重建 envelope”，metadata 丢失、provider 字段丢失、未建模 part 字段丢失等问题会继续存在。
- 如果直接把输出层改成“原消息为底的最小 patch”，需要重新定义 canonical 消息、suppressed 消息、result-group replacement、reminder synthetic 这几类消息在同一个输出数组中的组装规则；这是重构真正的设计工作量所在。
- 当前 debug snapshot 与部分 e2e 测试可能默认接受 `projection-replay` 风格 envelope；输出层一旦改成保真 patch，这些快照将大面积变化，容易造成“看起来改了很多”的破坏性感受。
- `reasoning` 目前同时参与 replay、token 估算、compaction 输出抽取；若统一剥离，可能会改变 reminder 触发时机、compressible token 总量、部分压缩子流程输入输出表现，需要有意识地区分“预期修正”与“意外回归”。
- `CanonicalHostMessagePart` 目前本身就是裁剪结构；若最终目标是原消息保真，仅修改 `messages-transform` 还不够，`session-history` / replay 层也可能需要保留更多原始 envelope 数据作为 patch 基底。
