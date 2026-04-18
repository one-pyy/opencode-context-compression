# 下一步上下文：visible-id-prefix-missing-in-delete-mode

日期：2026-04-17

## 核心目标

确保所有消息（user、assistant、tool、result-group）在最终输出时都正确显示可见ID前缀（格式如 `[protected_000001_Ih]`、`[compressible_000002_Ab]`），包括 delete 模式的 result-group 消息应该显示为 `[id1~id2]` 格式。

## 用户用意猜测

- [高置信] 用户发现 AI 自己发送的消息看不到可见ID前缀，而用户消息可以看到，这违反了设计文档中"所有消息都应有可见ID"的要求。（依据：用户原话"是否能看到消息开头的msg id"、"所有的都该给id啊"）
- [高置信] 用户特别指出 delete 模式的消息格式应该是 `[id1~id2]`，与压缩消息相同，需要查看 DESIGN.md 中的完整规范。（依据：用户原话"设计上应当和压缩消息相同，是[id1~id2]"）
- [中置信] 用户希望新开一个上下文来完整阅读 DESIGN.md 并实现完整的可见ID系统，而不是继续在当前会话中修修补补。（依据：用户原话"我打算让你新开上下文，然后读完整个design.md"）

## 已确认事实

- 已修复：`messages-transform.ts` 第 246 行的对象展开顺序问题，确保 `messageID` 字段不会被覆盖。（来源：`src/runtime/messages-transform.ts` 第 242-247 行）
- 已修复：当 `message.parts` 存在时，第一个 text part 现在使用 `message.contentText` 而不是 `part.text`，以保留可见ID前缀。（来源：`src/runtime/messages-transform.ts` 第 206-214 行）
- 已验证：日志显示 `messageID` 字段已正确保留在所有 message parts 中。（来源：`logs/seam-observation.jsonl` 第 2、10 行）
- 已验证：`rendering.ts` 中对 canonical 消息和 compact 模式的 result-group 消息都调用了 `prependVisibleId`。（来源：`src/projection/rendering.ts` 第 194、220 行）
- **未修复**：`rendering.ts` 第 179 行，delete 模式的 result-group 消息没有调用 `prependVisibleId`，直接使用 `fragment.replacementText`。（来源：`src/projection/rendering.ts` 第 174-180 行）
- **未确认**：DESIGN.md 中关于 delete notice 的具体格式规范，只找到"极简 delete notice"的描述，但没有找到具体应该是 `[id1~id2]` 格式的明确说明。（来源：`DESIGN.md` 搜索结果）

## 推断与判断

- [高置信] delete 模式的 result-group 消息缺少可见ID前缀是一个 bug，因为设计文档要求所有消息都应有可见ID，且用户明确指出应该是 `[id1~id2]` 格式。（依据：用户原话 + DESIGN.md 第 176 行"assistant 的 visible id 直接放到正文最前面"）
- [中置信] delete notice 的格式应该是 `[startVisibleId~endVisibleId]`，表示被删除的消息范围，这与 mark 的表示方式一致。（依据：DESIGN.md 中 `M[U1~T1.2]` 和 `C[A1.1~T1.2]` 的符号约定）
- [中置信] 当前修复可能不完整，因为只处理了第一个 text part，但 assistant 消息可能有多个 parts（reasoning、tool、text 混合），如果第一个 part 不是 text，可见ID可能仍然缺失。（依据：`messages-transform.ts` 第 203-251 行的分支逻辑）
- [低置信] 可能需要为纯工具调用的 assistant 消息生成合成壳消息，但当前代码中没有看到这个逻辑。（依据：DESIGN.md 第 176-188 行关于"纯工具调用时的合成 assistant 消息"的说明）

## 相关上下文入口

- `DESIGN.md` — 完整的设计文档，包含可见ID系统的所有规范（第 5 章）、delete notice 格式（第 4.4、10.2 节）、消息ID放置规则（第 2.4、2.5 节）
- `src/projection/rendering.ts` — 第 170-196 行处理 result-group 消息的渲染，第 174-180 行是 delete 模式分支，缺少可见ID前缀
- `src/runtime/messages-transform.ts` — 第 195-276 行将 projection 消息转换为最终 envelope，第 203-251 行处理有 parts 的情况
- `src/identity/visible-sequence.ts` — 第 51-57 行 `prependVisibleId` 函数，负责添加 `[visibleId]` 前缀
- `logs/seam-observation.jsonl` — 可以验证最终输出的消息结构和字段
- `logs/runtime-events.jsonl` — 可以看到 projection 的统计信息，包括 visibleKindCounts

## 项目相关概要

- **五层架构**：Canonical History（只读真相源）→ Sidecar State（SQLite持久化）→ Policy（分类计算）→ Projection（决定最终消息）→ Execution/Scheduling（后台压缩）
- **可见ID系统**：每条消息有永久递增的6位序号 + 2位校验码，格式为 `{kind}_{seq6}_{suffix}`，kind 可以是 `protected`、`compressible`、`referable`
- **消息流转**：`rendering.ts` 生成 `ProjectedPromptMessage`（包含 `contentText` 和 `parts`）→ `messages-transform.ts` 转换为 `MessagesTransformEnvelope`（最终输出格式）
- **关键点**：`contentText` 应该包含可见ID前缀（通过 `prependVisibleId` 添加），`parts` 是原始消息部分（可能不包含前缀）
- **当前问题**：delete 模式的 result-group 在 `rendering.ts` 中没有调用 `prependVisibleId`，导致最终输出缺少可见ID

## 约束与边界

- 不要修改 canonical host history，插件只读取不写入
- 不要改变 SQLite sidecar 的数据模型，只修改 projection 和 transform 逻辑
- 保持 `prependVisibleId` 的调用位置在 projection 层（`rendering.ts`），不要在 transform 层重复添加
- delete notice 应该是"极简"的，不要添加额外的说明文字，只保留可见ID范围

## 本轮明确避免事项

- 不要只修复表面问题而忽略设计文档的完整要求
- 不要假设 delete notice 的格式，必须查阅 DESIGN.md 确认
- 不要在没有完整理解可见ID系统的情况下继续修改代码

## 缺失信息 / 待确认输入

- **DESIGN.md 中 delete notice 的确切格式规范**：搜索只找到"极简 delete notice"，但没有找到具体格式应该是 `[id1~id2]` 的明确说明，需要完整阅读 DESIGN.md 确认
- **delete 模式的 visibleId 如何计算**：当前 delete 分支（第 174-180 行）没有 `visibleId` 字段，不清楚应该使用什么 ID
- **纯工具调用的 assistant 消息是否需要合成壳消息**：DESIGN.md 提到需要，但当前代码中没有看到实现
- **第一个 part 不是 text 时如何处理**：当前修复只处理了第一个 text part，但如果 assistant 消息以 reasoning 或 tool part 开头，可见ID可能仍然缺失

## 风险与未决问题

- 当前修复可能不完整，因为只处理了"有 parts 且第一个是 text"的情况，其他情况（如第一个 part 是 reasoning、tool、或完全没有 text part）可能仍然缺少可见ID
- delete notice 的格式如果理解错误，可能导致 AI 无法正确引用被删除的消息范围
- 如果 DESIGN.md 中有更多关于可见ID系统的细节要求（如 reminder 消息、合成 assistant 壳消息等），当前实现可能不符合规范
- 需要验证修复后的代码是否真的能让 AI 看到自己发送的消息的可见ID，可能需要实际测试或查看最终发送给模型的 prompt
