# Prompt 资产清单与契约

## 文档定位

本文档描述当前 prompt 资产的角色分工与硬约束。运行时真实 prompt 文件仍保留在 `prompts/` 下，docs 只记录其契约。

普通压缩和退役都保留材料中仍有用的判断方法，尤其是揭示哪些条件会改变选择的对照，避免把它们当作可省略的执行过程。

## 压缩 Prompt

- `prompts/compaction.md`

这是压缩时使用的 system prompt 模板，运行时可以注入：

- 删除许可指令
- 本次执行模式说明
- 输入格式说明
- 输出要求

### 决定、来源与有效期

两种模式都要让接手者分清用户要的结果、项目约定、验收判据、助手选择的手段和证据实际覆盖的范围。外层 `hint` 优先于默认取舍建议，可补充选区外更新；它不能覆盖提示词硬约束、改写事实或授权关系。补充信息须标明主模型转述、来源与适用范围；与选区记录冲突且无法核实时保留不确定性。历史提醒里的调度语句只服务当时的执行，引用目标和后续判断按各自来源处理。

普通压缩保持受保护原文及时间位置，只整理可压缩部分；旧窗口中的候选不能在文末变成当前指令。退役时先辨认消息内的真实来源，未明确归于用户的约束可以写入“项目约定与执行边界”；用户决定来自摘要转述时注明来源。详见[回放核对](../prompting/compaction-prompt-evaluation.md#真实输入的对照回放)。

### scratchpad 处理（硬约束）

[工作记录](../../../prompts/compaction.md#工作记录) 由主模型通过 `hint` 指定取舍，压缩模型核对原文并合并为文末单块附录。

普通正文继续遵守 opaque 窗口规则；文末附录的来源映射由 [压缩生命周期](../compaction/compaction-lifecycle.md#不可压缩占位块) 规定。模型保留质量需按真实输出评价，结构校验和片段映射测试只证明内容可被保存。

## Delete Prompt 契约

delete 使用独立 prompt 资产 `prompts/delete.md`，实施状态见 [删除契约](../compaction/allow-delete.md#实施状态)。其转换定义为：

- 输入：按 [输入选择](../compaction/allow-delete.md#输入选择) 组装的 transcript 与主 agent 提供的有效性上下文。
- 转换：按 [目标与保留标准](../compaction/allow-delete.md#目标与保留标准) 提炼后续有效信息，保留来源身份、适用范围和不确定性。
- 输出：按 [输出与替换](../compaction/allow-delete.md#输出与替换) 生成 `compression_output`，使用下述公共 JSON envelope。`compression_output` 必须以 `## 用户相关信息` 开始，集中承载仍有效的用户要求、用途、非目标、偏好、授权和未决用户事项；每条用户信息标明 `[用户明确要求]`、`[用户确认]`、`[用户授权]`、`[用户偏好]` 或 `[用户未决]` 来源标签。其余实现事实和证据边界放在后续标题中。具体模板和正向示例以 `prompts/delete.md` 为准。

文件写入与选区职责见 [主 agent 与本地文档职责](../compaction/allow-delete.md#主-agent-与本地文档职责)。prompt 负责模型转换规则，runtime 负责模式对应的输入构造、JSON 与来源范围校验、结果组完整性和持久化；compact 的 opaque 原文保留要求不能直接套用到 delete。

## Reminder Prompt

常驻提示负责判断信息价值和恢复责任。会话开头与提醒在操作前强调保护在用材料、检查遗漏和继续原任务；具体清单格式由 `compression_inspect` 说明，选区、摘要覆盖与冲突重试由 `compression_mark` 说明。退役时由 `context-retire` 指导本地留存与核对，避免多份提醒分别维护同一套操作流程。

四个基础 reminder prompt 文件：

- `prompts/reminder-soft-compact-only.md`
- `prompts/reminder-soft-delete-allowed.md`
- `prompts/reminder-hard-compact-only.md`
- `prompts/reminder-hard-delete-allowed.md`

摘要退役追加正文：`prompts/reminder-retire.md`，配置入口为 `reminder.promptPaths.retire`。

退役追加正文使用完整的 `<model_instruction>` 开始与结束标签独立包裹；追加在基础提醒之后，标签随正文原样进入工具结果。

这些 reminder prompt 是纯文本正文资产，不是模板。其模型可见承载形态由 `compaction/reminder-system.md` 定义；目标态下正文进入 no-op tool result，而不是独立 user 消息。

四个基础变体都提醒对未压缩原文执行 compact；摘要达到条件时追加的正文要求主 agent 检查并退役不再需要的已压缩内容。选择规则见 [摘要退役追加指令](../compaction/reminder-system.md#摘要退役追加指令)。

## 上下文整理 Skill

仓库资产为 [skills/context-retire/SKILL.md](../../../skills/context-retire/SKILL.md)。它面向主 agent，负责本地文件留存、最终信息核对与 delete 选区；`prompts/delete.md` 面向压缩模型，只负责输入到整理结果的转换。

在宿主的 skill 搜索目录中安装或链接整个 `context-retire` 目录后，用户要求整理或 reminder 附带退役指令时，由主 agent 按其流程执行。此前未加载时提示调用 skill 工具，已完整加载时直接复用；插件本身只提供提醒，不执行 skill 工具。选区规则见 [退役执行准则](../compaction/allow-delete.md#退役执行准则)。仓库提供资产，部署时需安装或链接；skill 或工具不可用时，保留内容并继续可执行的 compact 工作。

## 当前状态

旧 `prompts/reminder-soft.md` 和 `prompts/reminder-hard.md` 属于旧版资产，应由四个按 severity × allowDelete 拆分的文件替代。

## 硬约束

- reminder prompt 不使用变量模板
- compaction prompt 是模板
- delete 的独立 prompt 资产遵守 [Delete Prompt 契约](#delete-prompt-契约)
- compaction 响应使用 JSON 对象中的唯一必需 `plan`、唯一必需 `compression_output`、可选且可省略 `explanation`；字段按 `plan` → `compression_output` → `explanation` 顺序生成，`plan` 仅用于执行前自检，不进入最终记忆轨迹
- runtime 只提取 JSON 的 `compression_output` 字符串参与模式对应的校验、source range 映射与持久化；compact 执行 opaque 编号校验，其他 JSON 字段不进入最终轨迹
- 不允许 builtin prompt fallback
- 缺文件、空文件或格式错误时应 fail fast

## 相关文档

- `../compaction/reminder-system.md`
- `../prompting/compaction-prompt-evaluation.md`
