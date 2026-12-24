# Reminder 系统（已实现）

## 文档定位

本文档描述 reminder 的语义、token 口径、阈值与重复 cadence 规则、prompt 选择方式，以及 thinking-safe 的模型可见承载形态。

## 架构模型

soft/hard reminder 与满足条件的 [cpmark 用户提醒](#cpmark-用户提醒)都是 projection 阶段生成的模型可见 artifact，不写入宿主长期历史。

- 从 canonical history 和已提交 replacement 持续计算得出
- 相同投影状态导出相同 reminder 位置
- 不是 durable synthetic message
- 作为独立 projection artifact 插入在触发 milestone 的消息之后

历史实现曾采用 `chat.params` 决策并在 `messages.transform` 尾部追加 staged reminder 的方式修复“模型不可见”问题。当前契约进一步收敛为 deterministic projection：decision / cadence 仍可由调度层计算，但最终以 canonical history 派生的 projection artifact 出现在模型可见世界中。

## 模型可见承载形态（已实现）

基础 reminder materialize 为明确的 no-op 工具调用 / 工具结果对：

```text
assistant: tool_call opencode_context_compression_notice({})
tool: tool_result <reminder prompt text>
```

工具说明必须保持短而稳定：永远不要调用此工具；此工具只会返回上下文管理提醒；模型需要关注返回内容，并按其中的要求处理上下文。

### 承载不变式

- 每个基础 reminder 必须 materialize 为完整的 tool-call / tool-result 对，不能产生悬空 tool call。
- no-op 工具名必须稳定，例如 `opencode_context_compression_notice`。
- no-op 工具没有语义输入；如果 provider 协议强制工具调用带参数，只能使用空对象 `{}`。
- prompt 正文放在 tool result 中，模型必须关注 tool result 内容。
- 紧随 reminder 的 inspect 也以完整工具调用/结果对承载，输入明确包含 `mode` 与 `to`，正文对应相同模式和跨度。
- 满足 cpmark 间歇条件时，synthetic user 位于对应 no-op 和 inspect 的完整工具结果之后，不能插在任一 tool call 与 result 之间。
- no-op 工具不得进入 compaction mark tree，不得写入宿主 canonical history，不得改变 sidecar 真相源。
- 投影层仍必须保留原始 canonical `reasoning` part；no-op reminder 不能替代 provider 要求原样传回的 reasoning / signature / encrypted reasoning item。

### thinking / tool continuity 边界

no-op 工具载体的目的不是让服务端完全无感，而是避免基础 `user` reminder 把当前 assistant 工具循环切成新的用户回合。对 Anthropic、Gemini、OpenAI 这类带 thinking block、thought signature 或 reasoning item 的 provider，基础请求形态应保持“assistant 产生工具调用，随后收到对应工具结果”的语义，而不是“用户中途插入新消息”。

cpmark synthetic user 是高位强化提醒的明确例外：它只在完整工具结果之后开始新的用户回合，不破坏工具调用闭合性；实际 provider 的分组兼容性仍属于 live verification 边界。

OpenCode materialization 层接受 projection 生成的工具调用/结果对，并把它转换成 provider 合法的 tool-use / tool-result 结构。回归测试必须证明：基础 no-op reminder 是合法且闭合的工具调用结果对，选中的 cpmark user 位于对应 notice 和 inspect 之后。

## Token 口径

`hsoft` 与 `hhard` 的 token 计数基于当前投影后仍可见、且 `visibleState === "compressible"` 的 canonical 消息 token。

即：

- `system` 不计入
- 短 `user` 不计入
- 长 `user` 计入
- `assistant` 计入
- `tool` 计入

已被 replacement 隐藏的原始消息不再计入 reminder / toast 展示口径；否则压缩后旧窗口 token 会继续累加，导致 toast 显示高于当前模型实际可见的待压缩 token。

## 首次触发规则

- 潜在可压 token 首次达到 `hsoft` → 触发 soft reminder
- 潜在可压 token 首次达到 `hhard` → 触发 hard reminder，hard 覆盖 soft

## 强提醒量化建议

hard reminder 在基础正文后追加动态指标。例如，提醒锚点处有 150000 词元的可压缩原文时显示：

> 当前可压缩原文共 150000 词元，建议本轮标记覆盖超过 100000 词元。按完整任务选区；符合条件的内容不足时说明原因。必须保留仍需要的项目规则、指引、任务文件，优先保留仍需使用的上下文。

提醒正文自动填入实际统计值：原文量是提醒锚点及此前当前可见 compressible 原文的策略词元合计，与 hard 阈值使用同一口径；建议量按原文量的三分之二向下取整。两种 hard 提醒均使用该规则，soft 正文保持不变。计算只读取锚点前缀，后续消息增长不改写未变化前缀中的指标。

建议量是本轮成功 compact 标记覆盖的可压缩原文去重词元量，不是每个标记的最低量，也不是预计净节省量；模型按标记结果的 [tokenCount](mark-tool-contract.md#标记范围词元数) 核对，不能将重叠范围重复累计。选区仍须满足内容保留规则；安全候选不足时说明限制，不强制扩大到活跃内容。

## 重复 cadence

当前 reminder 设计保留：

- `hsoft`
- `hhard`
- `softRepeatEveryTokens`
- `hardRepeatEveryTokens`

重复 cadence 已从旧 message-count 语义收敛为按 token 配置的重复 cadence。

## Reminder 锚点

reminder 锚定在实际跨过 milestone 的那条 compressible 消息之后。

同一条消息同时跨过多个 milestone 时，只生成最高 token 阈值对应的一条 reminder，并附带一份 inspect 清单。软、硬阈值同时跨过时保留 hard reminder；所有已跨过的阈值仍推进，后续消息从下一个未跨过的阈值继续触发，不补发被合并的提醒。不同消息锚点的提醒保持独立。

## Reminder Prompt 文件

根据 `severity × allowDelete`，当前需要四个 prompt 文件：

- `prompts/reminder-soft-compact-only.md`
- `prompts/reminder-soft-delete-allowed.md`
- `prompts/reminder-hard-compact-only.md`
- `prompts/reminder-hard-delete-allowed.md`

这些都是 reminder prompt 正文，不是模板。正文进入 no-op tool result，不作为独立 user 消息注入。

## `allowDelete` 对措辞的影响

- 所有基础 reminder 都引导对未压缩原文使用 `mode=compact`，soft/hard 阈值、重复 cadence、类型与锚点保持不变。
- `allowDelete=true` 且满足下述摘要阈值时，在原 reminder 后追加退役指令；否则保留普通 compact 清单。
- delete 的内容判断与文件留存遵循 [退役执行准则](allow-delete.md#退役执行准则)，由 skill 承载。

## 摘要退役追加指令

`reminder.hdelete` 默认 `60000`，只影响已产生的 soft/hard 提醒：按投影顺序累计该提醒锚点之前实际可见的 compact 摘要，累计量严格大于 `hdelete` 且 delete 能力开启时，追加 `prompts/reminder-retire.md`，附带 inspect 切换为 `mode="delete"`。阈值以下及恰好等于阈值的位置保留 compact 提醒；后段摘要新增或应用不会反改未变化前缀中的提醒正文、inspect 输入及清单。摘要替换自身改变前缀不属于此保证。摘要超过阈值但 soft/hard 尚未触发时，不生成提醒。阈值与 soft/hard 使用不同基数，不要求大小顺序。

基础投影为每条实际可见消息预计算完整正文词元量，包括结构化工具的输入、正常输出及错误正文；摘要累计只使用当前已应用的 compact 摘要文本，未应用或被覆盖的结果、隐藏原文、system、protected 用户消息及 delete 替换文本不计入。计算使用现有文本估算器与服务缓存，本地计数服务不可用时回退字符估算。面板的 del 是完整基础投影的摘要合计，直接复用本次投影结果；提醒判断使用同一批摘要计数的锚点前缀合计，不使用异步落盘的旧统计。

追加指令保留两个动作：未压缩原文用 compact；已压缩摘要按后续是否有用检查并退役。此前未加载 `context-retire` 时再加载，已完整加载则复用。删除准则见 [退役执行准则](allow-delete.md#退役执行准则)。

delete inspect 的 compressible 行可用于 compact 选区，referable 行用于摘要退役候选；protected 行不显示，用户要求与范围边界仍须从上下文核对。它只覆盖 reminder 锚点及此前的可选跨度；所需候选超出跨度或清单缺失时，主 agent 再请求 inspect。条目按当前可见文本计数，具体口径见 [Inspect 工具契约](mark-tool-contract.md#inspect-工具契约)；referable 使用与面板 del 相同的预计算摘要计数。清单总量还包含原文，不能作为摘要 del。

## 压缩完成后的 reminder 清理

当某个压缩窗口成功提交 replacement 后，该窗口内已过期的 reminder 应从最终 projection 中消失。

这属于 effective prompt set 清理，不表示宿主 durable history 被物理删除。

## cpmark 用户提醒

`reminder.cpmarkThreshold` 是正整数，默认 `190000`。cpmark 不读取异步面板统计，也不独立产生提醒节奏，而是在每个实际生成的 soft/hard reminder 锚点按同一次基础投影的可见前缀判断：`del + comp > cpmarkThreshold + protected`。等于上限不过线，reasoning 不参与计算。

三桶前缀与面板口径一致：`del` 是锚点及此前已应用的 compact 摘要词元量；`comp` 是可见 compressible canonical 消息的策略词元量；`protected` 是 system、受保护 user 和 delete replacement 的可见词元量。后续消息增长不改写未替换前缀中的判定，replacement 自身改变前缀不属于此保证。

只有实际生成 reminder 且过线的锚点才增加高位序号。第 1、4、7……条高位 reminder 保留原有 no-op 和 inspect，并在它们的完整工具结果之后附加 `source = "synthetic"`、`role = "user"` 的 cpmark artifact。任一投影位置未过线都会将当前高位序号清零，之后重新过线时从第 1 条重新计数；replacement 清理旧 reminder 时，对应 user 一并消失，并按新的有效投影重建序号。

强化提醒使用 `<system-reminder>` 外框，正文见 [CPMARK_REMINDER_TEXT](../../../src/projection/reminder-service.ts)。它和基础提醒都指向常驻的「压缩前任务」及 `compression_mark` 的「如何写 hint」。已有清单覆盖所需范围和模式时直接复用；上一轮成功标记的覆盖量已达到预期时可忽略本次强化提醒。动态目标与选区清单仍由同一锚点的工具结果提供。

cpmark user 的 text part 标记为 `synthetic: true`，visible id 由 reminder 锚点和 milestone 稳定派生。新实现不调用 `client.session.prompt`，不写 canonical history，也不维护 sidecar 激活状态；已经存在于旧宿主历史中的真实 cpmark user 不删除，仍按 canonical user 正常重放。cpmark 本身不会发起压缩，后续处理仍依据同一锚点的 no-op 正文和 inspect 清单。

## 大批量替换后的全局审视

普通审视关注判断优先级的依据是否反映用户处境；接任审视在有反例或反复纠正时检查双方可能沿用的共同假设。沿用原有回答和调度方式。

长程工作可能一直在推进一个已经不值得优先投入的局部问题。审视让主会话对照用户目的、实际成果和未解决事项重新选择下一步。累计替换量只是选择审视时机的依据，不能证明模型偏航或审视有效。

按主会话跨请求累计最终投影中首次被替换的可压缩原文策略词元。按结果片段去重，扣除已应用范围；不计摘要文本、受保护消息、后台刚生成但未显示的结果或历史重放。子会话只确认替换。累计达到 200,000 时生成一条待写提醒，独立于压缩和替换门槛。升级前已应用的结果不追计。

提醒通过 `session.prompt(noReply: true)` 追加到宿主历史，角色为 user，正文是带来源的 `<system-reminder>`，不是用户授权。当前请求不含这条提醒。助手调用工具时在工具执行前写入，下一次模型请求中位于助手及其工具结果之后；直接结束时在会话进入空闲时写入，等自然续跑。提醒之后可以还有其他消息。提前在生成助手内容前写入会让宿主在直接结束后额外回复一次；只等空闲又会漏掉连续工具续轮。

只有确认宿主保存了对应消息和正文后才清零本周期（超额不结转）并增加一次。写入失败保留累计和待写标识，后续交付先核对历史，避免回执丢失导致重复写入。同一会话的并行工具共享一次交付。侧栏见[面板](../operator/tui-panel.md)。

两种审视都由负责人作决定。正在执行时先用 `<状态切换>` 说明切回负责人，已经是负责人就直接审视。普通审视用 `<global_review>` 比较继续、换路或交付的实际收益。每第 3、6、9……次写入改为接任审视：先结合用户原意、相关的项目取舍和实际成果，独立判断本次责任和交付深度，再评价此前对问题的理解、方案与完成标准，用 `<takeover>` 回答。只有决定继续集中解决具体问题时才用 `<状态切换>` 切换为执行者；可以直接交付。只有受托判断整个项目的方向时才展开全局评估。发现范围外的问题不扩大授权。评价效果要看判断依据和后续行动；换方向的次数本身不说明判断优劣。

两种情况都可以先查资料，调整方向须在授权内安全收尾。若前一次尚未结束，模型忽略新提醒并完成前一次；已写入的提醒照常计数。插件不检测回答，不监督选择。目标自动续跑只唤醒原目标，先完成在途判断，再按结论推进。提示词见 `src/runtime/global-review.ts`。

## 相关文档

- `allow-delete.md`
- `../projection/message-classification-and-visible-state.md`
- `../config/prompt-assets.md`
