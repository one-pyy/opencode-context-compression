# 下一步上下文：实现 LLM 压缩调用

日期：2026-04-18

## 核心目标

完成 `background-compaction-executor.ts` 中的 LLM 压缩调用实现，使得当 `chat.params` hook 调度压缩任务后，系统能够真正调用 LLM 执行压缩，并将结果保存到数据库，最终通过 Toast 通知用户。

## 用户用意猜测

- [高置信] 用户希望完整打通压缩执行流程，因为之前已经完成了调度、数据库、Toast 显示等所有周边基础设施，只差最后的 LLM 调用实现。
- [高置信] 用户提到"之前调研过 opencode 现成的 ai 调用方案"，说明希望复用 OpenCode 已有的 LLM 调用机制，而不是从零实现一个新的 transport。
- [中置信] 用户关心的是"能跑起来"而不是"完美架构"，因为当前已经有占位符实现，只需要填充真正的 LLM 调用逻辑。

## 已确认事实

- 压缩调度流程已完整实现：`chat.params` hook → dispatcher 写入 `pending_compactions` 表 → `messages-transform` hook 触发 `executeBackgroundCompactions`。（来源：本轮实现的 `src/runtime/compaction-dispatcher.ts` 和 `src/runtime/background-compaction-executor.ts`）
- `MessagesTransformProjector` 接口已扩展，添加了 `getLastProjectionState()` 方法，可以访问完整的 `ProjectionState`。（来源：`src/runtime/messages-transform.ts`）
- `pending_compactions` 表已添加到数据库 schema，包含 `id`, `mark_id`, `created_at`, `processed` 字段。（来源：`src/state/sidecar-store/schema.ts`）
- `background-compaction-executor.ts` 当前只是占位符实现，打印日志但不执行实际压缩。（来源：`src/runtime/background-compaction-executor.ts` 第 48-49 行）
- 项目中已有 `buildCompactionRunInputForMark` 函数，可以从 `ProjectionState` 和 `markId` 构建完整的 `RunCompactionInput`。（来源：`src/compaction/replay-run-input.ts`）
- 项目中已有 `createContractLevelCompactionRunner`，接受 `inputBuilder`, `transport`, `outputValidator`, `resultGroupRepository` 并执行压缩。（来源：`src/compaction/runner/internal-runner.ts`）
- `runtimeConfig` 中有 `models` 字段（不是 `compactionModels`），包含模型列表。（来源：`src/config/runtime-config.ts` 第 115 行）
- OpenCode 主项目路径在 `/root/_/opencode/opencode`（用户提供）。

## 推断与判断

- [高置信] OpenCode 主项目中应该有现成的 LLM 调用 SDK 或 client，因为 OpenCode 本身就是一个 AI 编程助手，必然有调用 LLM 的基础设施。（依据：用户提到"之前调研过 opencode 现成的 ai 调用方案"）
- [中置信] 最可能的实现路径是：在 OpenCode 主项目中找到 LLM client → 创建一个 `CompactionTransport` 实现，包装这个 client → 在 `background-compaction-executor.ts` 中使用这个 transport。（依据：项目架构中 transport 是抽象接口，测试中使用 `createScriptedCompactionTransport`）
- [中置信] 可能需要通过 `PluginInput` 访问 OpenCode 的 LLM client，因为插件通常通过 `input.client` 访问宿主能力。（依据：`src/runtime/default-plugin-services.ts` 中已经使用 `input.client.session.messages`）

## 相关上下文入口

- `src/runtime/background-compaction-executor.ts` — 当前占位符实现，需要在这里添加真正的 LLM 调用逻辑。
- `src/compaction/transport/types.ts` — `CompactionTransport` 接口定义，需要实现的接口。
- `src/compaction/transport/scripted.ts` — 测试用的 transport 实现，可以作为参考。
- `src/compaction/replay-run-input.ts` — `buildCompactionRunInputForMark` 函数，用于构建压缩请求。
- `src/compaction/runner/internal-runner.ts` — `createContractLevelCompactionRunner` 实现，展示如何使用 transport。
- `/root/_/opencode/opencode` — OpenCode 主项目路径，需要在这里查找 LLM client 实现。
- `@opencode-ai/plugin` 包 — 插件 API 定义，`PluginInput` 类型可能包含 LLM client 访问方式。

## 项目相关概要

- 这是一个 OpenCode 插件项目，通过 `@opencode-ai/plugin` 包提供的 hooks 和 tools 与宿主交互。
- 压缩流程分为三层：调度层（scheduler）、执行层（runner）、传输层（transport）。
- Transport 是抽象接口，负责实际的 LLM 调用，当前项目只有测试用的 `ScriptedCompactionTransport`，没有真正的 LLM transport。
- Runner 负责重试、fallback、结果验证和数据库写入，已经完整实现。
- 当前缺失的只是 transport 层的真实 LLM 调用实现。

## 约束与边界

- 不要重新实现整个 LLM client，应该复用 OpenCode 已有的调用机制。
- 不要修改 runner 或 scheduler 的逻辑，只需要实现 transport 层。
- 保持 `CompactionTransport` 接口不变，新的 transport 实现必须符合这个接口。
- 不要改变压缩 prompt 的格式或内容，使用 `runtimeConfig.promptPath` 中的 prompt。

## 本轮明确避免事项

- 不要从零实现一个新的 LLM client，应该查找并复用 OpenCode 已有的。
- 不要把 transport 实现和 runner 逻辑混在一起，保持职责分离。
- 不要假设 LLM 调用方式，先在 OpenCode 主项目中找到实际的调用代码。

## 缺失信息 / 待确认输入

- OpenCode 主项目中 LLM client 的具体位置和使用方式（需要在 `/root/_/opencode/opencode` 中查找）。
- `PluginInput.client` 是否提供 LLM 调用能力，或者需要通过其他方式访问。
- 压缩调用是否需要特殊的 prompt 格式或参数（可能需要参考 `prompts/compaction.md`）。
- 是否需要处理流式响应，或者只需要等待完整响应。

## 风险与未决问题

- 如果 OpenCode 的 LLM client 不对插件开放，可能需要通过其他方式（如直接调用 API）实现 transport。
- 压缩调用可能需要较长时间（几秒到几十秒），需要确认是否会阻塞 `messages-transform` hook 的后续处理。当前实现使用 `.catch()` 异步执行，应该不会阻塞。
- 如果 LLM 调用失败，当前只是打印错误日志，不会重试。可能需要考虑是否需要在 transport 层或 runner 层实现重试逻辑（runner 已经有 fallback 机制）。
- 还不确定 `runtimeConfig.models` 中的模型名称格式是否与 OpenCode LLM client 期望的格式一致。
