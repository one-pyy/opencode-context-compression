# 下一步上下文：parsemodel-regex-fix-and-referable-visible-id

日期：2026-04-18

## 核心目标

让 opencode-context-compression 插件的压缩功能真正可用：修复 `parseModel()` 正则导致的 provider 解析错误，并确认 referable 消息的 visible ID 编号规则是否符合 DESIGN.md 的要求（压缩结果应使用被压缩消息的最小序号，而不是只显示前一个标号）。

## 用户用意猜测

- [高置信] 用户希望压缩功能立即可用，因为多次提到"只缺连接层"、"是否已经实现了 fallback"，说明期望当前实现已经接近完成状态。
- [高置信] 用户对 DESIGN.md 的实现契约非常在意，因为明确指出"referable 怎么只有前一个标号？design 里是怎么说的"，说明发现了实现与设计文档的偏差。
- [中置信] 用户希望看到详细的日志输出来调试问题，因为多次提到"报错信息最好是用 log 打出来"、"日志在这里"。
- [中置信] 用户对"script eval 逻辑"有特定期望，可能指 prompt 模板变量替换、动态 transcript 生成，或其他运行时逻辑，但具体含义尚未明确。

## 已确认事实

- **parseModel() 正则 bug 已修复**：将 `/^([^/.]+)(?:\.[^/]+)?\/(.+)$/` 改为 `/^([^/]+)\/(.+)$/`，现在能正确解析 `google.right/gemini-3-flash-preview` 为 `providerID = "google.right"`。（来源：`src/compaction/transport/direct-llm.ts` 第 322 行，本轮已修改）
- **Fallback 机制已实现**：`buildModelChain()` 会将 `input.build.model` 和 `input.compactionModels` 合并成模型链，按顺序尝试，失败后自动 fallback 到下一个模型。（来源：`src/compaction/runner/internal-runner.ts` 第 139-154 行）
- **Prompt 文件已正确加载**：配置文件指定 `promptPath: "prompts/compaction.md"`，通过 `resolvePromptAsset()` 读取文件内容并存入 `runtimeConfig.promptText`，最终作为 system prompt 传递给 LLM。（来源：`src/config/runtime-config.ts` 第 301-304 行、第 390-391 行；`src/runtime/background-compaction-executor.ts` 第 81 行；`src/compaction/transport/direct-llm.ts` 第 43 行）
- **DESIGN.md 关于 referable 的规则**：压缩结果（compact 消息）的 visible ID 序号应取被压缩消息的最小值。例如压缩了 `000003`、`000004`、`000005`，compact 消息的序号应为 `000003`。（来源：`DESIGN.md` 第 505-509 行）
- **DESIGN.md 关于三态分类**：消息分为 `protected`（system 消息、短 user 消息）、`compressible`（长 user 消息、assistant 消息、tool 消息）、`referable`（压缩结果块）。（来源：`DESIGN.md` 第 141-173 行、第 490-503 行）
- **配置文件中的 provider**：`~/.config/opencode/opencode.jsonc` 包含 `google.right` 和 `google.doro` 两个 provider，均有 `baseURL` 和 `apiKey`。（来源：`~/.config/opencode/opencode.jsonc` 第 59-158 行）
- **压缩调度流程已实现**：`chat.params` hook 检测需要压缩 → 写入 `pending_compactions` 表 → `messages-transform` hook 触发 `executeBackgroundCompactions` → 调用 LLM → 保存结果到 `result_groups` 表。（来源：`src/hooks/chat-params.ts`、`src/hooks/messages-transform.ts`、`src/runtime/background-compaction-executor.ts`）
- **本轮未验证压缩是否真正触发**：日志文件中完全没有 `[direct-llm]` 或 `[background-compaction]` 输出，说明压缩流程可能根本没有被触发，或者 console.log 没有输出到日志文件。（来源：用户报告"grep 日志文件结果为空"）

## 推断与判断

- [高置信] `parseModel()` 修复后，provider 解析错误应该消失，fallback 机制能正常工作。（依据：正则修复前会将 `google.right` 错误解析为 `google`，修复后能正确解析）
- [高置信] Referable 消息的 visible ID 编号可能未按 DESIGN.md 实现，需要检查 `src/projection/rendering.ts` 或 `src/identity/visible-id.ts` 中的序号分配逻辑。（依据：用户明确指出"referable 怎么只有前一个标号"）
- [中置信] console.log 可能不会输出到 OpenCode 的日志文件，需要使用独立日志文件或其他日志方式。（依据：代码中有 console.log 但日志文件中没有输出）
- [中置信] "script eval 逻辑"可能指 prompt 模板变量替换（如 `{{executionMode}}`），但当前 `resolvePromptAsset()` 只读取文件内容，没有看到模板引擎处理。（依据：`runtime-config.ts` 第 532 行只是 `readFileSync(assetPath, "utf8")`）
- [低置信] 压缩触发条件可能没有满足，导致 `pending_compactions` 表为空。（依据：没有直接证据，只是推测）

## 相关上下文入口

- `src/compaction/transport/direct-llm.ts` — LLM 调用实现，第 322 行是刚修复的 `parseModel()` 正则。
- `src/compaction/runner/internal-runner.ts` — Fallback 机制实现，第 139-154 行的 `buildModelChain()` 函数。
- `src/config/runtime-config.ts` — Prompt 文件加载逻辑，第 301-304 行、第 519-552 行的 `resolvePromptAsset()` 函数。
- `src/runtime/background-compaction-executor.ts` — 后台压缩执行器，第 81 行传递 `promptText` 给压缩 runner。
- `src/projection/rendering.ts` — 可能包含 referable 消息的 visible ID 渲染逻辑。
- `src/identity/visible-id.ts` — 可能包含 visible ID 序号分配逻辑。
- `DESIGN.md` 第 141-173 行 — 消息三态分类规则（protected/compressible/referable）。
- `DESIGN.md` 第 490-509 行 — Visible ID 格式示例和 compact 序号规则。
- `DESIGN.md` 第 1188-2116 行 — 第 15 章"2026-04 运行时重放模型详细解说"，详细说明 mark 工具、replacement、覆盖树等核心概念。
- `prompts/compaction.md` — 压缩 prompt 文件，包含 opaque slot 处理规则、零数据丢失哲学、执行模式等。
- `~/.config/opencode/opencode.jsonc` — OpenCode 配置文件，包含 provider 信息。
- `state/ses_*.db` — 会话数据库文件，包含 `pending_compactions` 和 `result_groups` 表。
- `/root/.local/share/opencode/log/2026-04-18T014320.log` — 最新的 OpenCode 日志文件。

## 项目相关概要

- **五层架构**：
  1. Canonical History（只读真相源）← OpenCode host history
  2. Sidecar State（SQLite）← replacement 结果组、sequence、lock、job
  3. Policy（纯计算）← 分类 compressible/protected/referable、判断压缩条件
  4. Projection（最终输出）← 决定模型可见消息
  5. Execution/Scheduling（后台调度）← compaction job、lock 文件、等待/恢复信号

- **压缩流程**：
  1. `chat.params` hook 在每次对话时检查是否需要压缩（基于 token 数量、消息数量等）
  2. 如果需要压缩，写入 `pending_compactions` 表
  3. `messages-transform` hook 在消息转换时调用 `executeBackgroundCompactions()`
  4. `executeBackgroundCompactions()` 读取 `pending_compactions`，为每个 mark 调用 LLM 生成摘要
  5. Runner 验证输出并保存到 `result_groups` 表
  6. Toast 通知用户压缩完成
  7. 下一轮 `messages.transform` 时，已提交的 replacement 才会真正替换 source span

- **Transport 层**：
  - `CompactionTransport` 接口定义了 `invoke(request)` 方法
  - `DirectLLMCompactionTransport` 实现：从配置文件读取 provider 信息 → 直接调用 Gemini/Anthropic/OpenAI API → 返回压缩文本
  - 不使用 `session.prompt()`，因为那需要会话上下文

- **Mark 与 Replacement 的关系**（DESIGN.md 第 15 章核心概念）：
  - Mark 是可重放意图记录，不是提前写入的业务状态
  - Projection 主入口是顺序重放历史里的 mark tool 调用
  - `mode` (compact/delete) 是冻结的，`allowDelete` 只是准入门槛
  - 压缩结果内部不可改写，但可作为原子块被更大范围包含

## 约束与边界

- 不要使用 `session.prompt()` 调用 LLM，因为它需要会话上下文，而压缩是后台独立任务。
- 不要修改现有的调度、验证、状态管理流程，只需要确保 Transport 层的 LLM 调用正确工作。
- 配置文件路径固定为 `~/.config/opencode/opencode.jsonc`，不要从其他地方读取。
- 支持的 provider 类型：`google.*` (Gemini)、`anthropic.*` (Anthropic)、`openai.*` (OpenAI)。
- Referable 消息的 visible ID 序号必须符合 DESIGN.md 第 5.3 节的规则：取被压缩消息的最小序号。
- 宿主历史是唯一真相源，插件不写入、不修改、不删除 OpenCode 的 canonical host history。
- SQLite 是侧车，只存插件派生结果与运行时状态。

## 本轮明确避免事项

- 不要再尝试用 `pluginInput.client.config.get()` 读取配置，因为返回的数据结构不包含 `provider` 字段。
- 不要再尝试用 `session.prompt()` 调用 LLM，因为临时会话是空的，LLM 会返回空响应。
- 不要假设 console.log 会输出到 OpenCode 日志文件，需要验证或使用其他日志方式。
- 不要在没有验证配置文件格式的情况下继续调试解析错误。
- 不要把"只缺连接层"理解成"所有其他部分都完美实现"，需要验证 referable visible ID 编号、prompt 模板处理等细节。

## 缺失信息 / 待确认输入

- **Referable visible ID 编号实现**：需要检查 `src/projection/rendering.ts` 或 `src/identity/visible-id.ts` 中的序号分配逻辑，确认是否按 DESIGN.md 第 5.3 节实现（取被压缩消息的最小序号）。
- **Prompt 模板变量处理**：需要确认是否有模板引擎处理 `promptText` 中的变量（如 `{{executionMode}}`），或者 prompt 文件本身就是纯文本。
- **压缩是否被触发**：需要确认 `pending_compactions` 表中是否有数据，以及 `executeBackgroundCompactions()` 是否被调用。
- **Console.log 输出位置**：需要确认 console.log 是否会输出到日志文件，或者需要使用其他日志方式（如写入独立文件）。
- **压缩触发条件**：需要确认什么情况下会触发压缩（token 阈值、消息数量等），以及当前会话是否满足条件。
- **"Script eval 逻辑"的具体含义**：用户提到"要符合像 script eval 的逻辑"，但具体指什么尚不明确，可能需要进一步澄清。

## 风险与未决问题

- **Referable visible ID 编号可能不符合 DESIGN.md**：用户明确指出"referable 怎么只有前一个标号"，说明当前实现可能只显示前一个消息的序号，而不是被压缩消息的最小序号。这会导致压缩结果的引用编号不正确。
- **日志不可见**：当前无法看到 `[direct-llm]` 和 `[background-compaction]` 日志，导致无法调试。可能需要：
  1. 检查 console.log 是否真的会输出到日志文件
  2. 使用独立日志文件（如 DCP 插件那样写入 `~/.config/opencode/logs/compression/`）
  3. 或者在前端显示错误信息（通过 Toast）
- **Prompt 模板变量可能未处理**：如果 prompt 文件中有模板变量（如 `{{executionMode}}`），但没有模板引擎处理，LLM 会收到未替换的原始文本，导致压缩行为不符合预期。
- **压缩未触发**：如果 `pending_compactions` 表为空，说明压缩根本没有被调度。需要：
  1. 检查 `chat.params` hook 的触发条件
  2. 手动插入一条测试数据到 `pending_compactions` 表，验证执行流程
- **Provider 配置缺失**：虽然配置文件中有 `google.right` 和 `google.doro`，但如果压缩使用的 model 字符串不匹配配置中的 provider ID，仍会报错 "Provider not found"。
- **DESIGN.md 第 15 章的复杂运行时模型**：第 15 章详细说明了 mark 工具、replacement、覆盖树等核心概念，这些概念的实现可能与前面章节的简化描述有细微差异，需要确保实现符合第 15 章的详细规则。
