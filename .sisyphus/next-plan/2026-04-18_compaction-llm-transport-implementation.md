# 下一步上下文：compaction-llm-transport-implementation

日期：2026-04-18

## 核心目标

让 opencode-context-compression 插件的后台压缩流程能够真正调用 LLM 生成压缩摘要，并将结果保存到数据库，最终在前端显示压缩完成通知。

## 用户用意猜测

- [高置信] 用户希望压缩功能真正可用，而不是只有框架代码。当前已经有完整的调度、状态管理、验证流程，唯独缺少真正的 LLM 调用实现。
- [高置信] 用户希望看到详细的日志输出来调试问题，因为多次提到"报错信息最好是用log打出来"、"日志在这里"。
- [中置信] 用户对当前实现的可靠性存疑，因为多次遇到错误后说"你不再清醒，交接"，暗示需要重新审视整个实现思路。

## 已确认事实

- 插件已正确加载。（来源：`/root/.local/share/opencode/log/2026-04-18T014320.log` 中有 `service=plugin path=file:///root/_/opencode/opencode-context-compression/src/index.ts loading plugin`）
- 压缩调度流程已实现：`chat.params` hook 检测需要压缩 → 写入 `pending_compactions` 表 → `messages-transform` hook 触发 `executeBackgroundCompactions`。（来源：`src/hooks/chat-params.ts`、`src/hooks/messages-transform.ts`、`src/runtime/background-compaction-executor.ts`）
- 已实现 `DirectLLMCompactionTransport`，支持 Gemini、Anthropic、OpenAI 三种 provider，直接调用 API 而不依赖会话。（来源：`src/compaction/transport/direct-llm.ts`）
- 配置文件路径为 `~/.config/opencode/opencode.jsonc`，格式为 `{ provider: { "provider.id": { options: { baseURL, apiKey } } } }`。（来源：用户提供的配置文件内容）
- 最后一次错误是 JSONC 解析失败：`JSON Parse error: Unterminated string`。（来源：用户报告的错误信息）
- 已添加详细日志，但**没有看到任何 `[direct-llm]` 或 `[background-compaction]` 日志输出**，说明压缩流程可能根本没有被触发，或者 console.log 没有输出到日志文件。（来源：`grep` 日志文件结果为空）

## 推断与判断

- [高置信] 压缩流程可能没有被触发，因为日志文件中完全没有 `[background-compaction]` 输出，而代码中明确有 `console.log("[background-compaction] Found ...")`。（依据：`grep` 结果为空 + 代码中存在 console.log）
- [高置信] JSONC 解析错误很可能是配置文件格式问题，而不是解析器问题，因为已经使用了 `jsonc-parser` 库。（依据：`jsonc-parser` 是成熟库 + 错误信息是 "Unterminated string"）
- [中置信] console.log 可能不会输出到 OpenCode 的日志文件，需要使用其他方式记录日志（如写入独立日志文件）。（依据：代码中有 console.log 但日志文件中没有输出）
- [低置信] 压缩触发条件可能没有满足，导致 `pending_compactions` 表为空。（依据：没有直接证据，只是推测）

## 相关上下文入口

- `src/compaction/transport/direct-llm.ts` — LLM 调用实现，包含详细日志输出（第 135-195 行）。当前使用 `jsonc-parser` 解析配置文件。
- `src/runtime/background-compaction-executor.ts` — 后台压缩执行器，包含 console.log 输出（第 40-41 行）。
- `src/hooks/messages-transform.ts` — 触发后台压缩的 hook。
- `src/hooks/chat-params.ts` — 检测需要压缩并写入 `pending_compactions` 的 hook。
- `~/.config/opencode/opencode.jsonc` — OpenCode 配置文件，包含 provider 信息。**需要检查是否有格式错误（未闭合的字符串）**。
- `/root/.local/share/opencode/log/2026-04-18T014320.log` — 最新的 OpenCode 日志文件。
- `state/ses_*.db` — 会话数据库文件，包含 `pending_compactions` 表。可以用 SQLite 工具查看是否有待处理的压缩任务。

## 项目相关概要

- **压缩流程**：
  1. `chat.params` hook 在每次对话时检查是否需要压缩（基于 token 数量、消息数量等）
  2. 如果需要压缩，写入 `pending_compactions` 表
  3. `messages-transform` hook 在消息转换时调用 `executeBackgroundCompactions()`
  4. `executeBackgroundCompactions()` 读取 `pending_compactions`，为每个 mark 调用 LLM 生成摘要
  5. Runner 验证输出并保存到 `result_groups` 表
  6. Toast 通知用户压缩完成

- **Transport 层**：
  - `CompactionTransport` 接口定义了 `invoke(request)` 方法
  - `DirectLLMCompactionTransport` 实现：从配置文件读取 provider 信息 → 直接调用 Gemini/Anthropic/OpenAI API → 返回压缩文本
  - 不使用 `session.prompt()`，因为那需要会话上下文

- **状态管理**：
  - 使用 SQLite 数据库（`state/ses_*.db`）存储会话状态
  - `pending_compactions` 表：待处理的压缩任务
  - `result_groups` 表：已完成的压缩结果

## 约束与边界

- 不要使用 `session.prompt()` 调用 LLM，因为它需要会话上下文，而压缩是后台独立任务。
- 不要修改现有的调度、验证、状态管理流程，只需要实现 Transport 层的 LLM 调用。
- 配置文件路径固定为 `~/.config/opencode/opencode.jsonc`，不要从其他地方读取。
- 支持的 provider 类型：`google.*` (Gemini)、`anthropic.*` (Anthropic)、`openai.*` (OpenAI)。

## 本轮明确避免事项

- 不要再尝试用 `pluginInput.client.config.get()` 读取配置，因为返回的数据结构不包含 `provider` 字段。
- 不要再尝试用 `session.prompt()` 调用 LLM，因为临时会话是空的，LLM 会返回空响应。
- 不要假设 console.log 会输出到 OpenCode 日志文件，需要验证或使用其他日志方式。
- 不要在没有验证配置文件格式的情况下继续调试解析错误。

## 缺失信息 / 待确认输入

- **配置文件格式是否正确**：需要检查 `~/.config/opencode/opencode.jsonc` 是否有未闭合的字符串或其他 JSON 格式错误。
- **压缩是否被触发**：需要确认 `pending_compactions` 表中是否有数据，以及 `executeBackgroundCompactions()` 是否被调用。
- **console.log 输出位置**：需要确认 console.log 是否会输出到日志文件，或者需要使用其他日志方式（如写入独立文件）。
- **压缩触发条件**：需要确认什么情况下会触发压缩（token 阈值、消息数量等），以及当前会话是否满足条件。

## 风险与未决问题

- **日志不可见**：当前无法看到 `[direct-llm]` 和 `[background-compaction]` 日志，导致无法调试。可能需要：
  1. 检查 console.log 是否真的会输出到日志文件
  2. 使用独立日志文件（如 DCP 插件那样写入 `~/.config/opencode/logs/compression/`）
  3. 或者在前端显示错误信息（通过 Toast）

- **JSONC 解析错误**：配置文件可能有格式问题。需要：
  1. 手动检查 `~/.config/opencode/opencode.jsonc` 的格式
  2. 或者在解析失败时输出配置文件内容的前 500 字符，帮助定位问题

- **压缩未触发**：如果 `pending_compactions` 表为空，说明压缩根本没有被调度。需要：
  1. 检查 `chat.params` hook 的触发条件
  2. 手动插入一条测试数据到 `pending_compactions` 表，验证执行流程

- **Provider 配置缺失**：如果配置文件中没有对应的 provider（如 `google.xxx`），会报错 "Provider not found"。需要确认：
  1. 配置文件中有哪些 provider
  2. 压缩使用的 model 字符串（如 `google.doro/gemini-3-flash-preview`）是否匹配配置中的 provider ID

## 下一步建议（仅供参考，不是执行指令）

1. **验证配置文件格式**：手动打开 `~/.config/opencode/opencode.jsonc`，检查是否有未闭合的字符串或其他格式错误。
2. **改进日志输出**：考虑写入独立日志文件（`~/.config/opencode/logs/compression/daily/{date}.log`），而不是依赖 console.log。
3. **验证压缩触发**：查询 `state/ses_*.db` 中的 `pending_compactions` 表，确认是否有待处理的任务。
4. **手动测试 LLM 调用**：写一个独立脚本（如 `scripts/test-llm-call.ts`），直接调用 `DirectLLMCompactionTransport`，验证配置读取和 API 调用是否正常。
5. **添加错误通知**：在 `executeBackgroundCompactions()` 的 catch 块中，通过 Toast 显示错误信息，让用户能在前端看到问题。
