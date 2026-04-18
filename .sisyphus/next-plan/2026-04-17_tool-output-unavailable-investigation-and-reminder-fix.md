# 下一步上下文：tool-output-unavailable 调查与 reminder 未触发修复

日期：2026-04-17

## 核心目标

1. 理解 "Tool output unavailable (context compacted)" 占位符的来源和处理机制，确认这是否是预期行为
2. 修复 reminder 未触发的问题（参见 `ses_263feb566ffeznx51TDhMKvMAp.out.json`）
3. 构建 JSON 裁剪工具，用于高效读取 debug snapshot 文件（裁剪长字符串字段）

## 用户用意猜测

- [高置信] 用户认为当前对 "Tool output unavailable" 的处理可能不正确，需要确认这是 feature 还是 bug，因为用户说"总之没破缓存，或许是 feature"
- [高置信] 用户发现了 reminder 未触发的实际问题，需要修复，因为明确指出了具体的 debug snapshot 文件
- [中置信] 用户希望有更好的工具来分析 debug snapshot，因为这些文件包含大量长字符串，直接读取效率低

## 已确认事实

- 在 `ses_2641ad204ffe1T81UfoNNC6kQC` session 中，发现输入消息包含 `role: user` + `tool_result` part + 内容 "Tool output unavailable (context compacted)" + **没有 message ID**。（来源：`logs/debug-snapshots/ses_2641ad204ffe1T81UfoNNC6kQC.in.json`）
- 该消息在输出中变成了 `role: assistant` + 只有可见ID `[compressible_000003_Ke]`。（来源：`logs/debug-snapshots/ses_2641ad204ffe1T81UfoNNC6kQC.out.json`）
- 该 session 的数据库是空的（0 字节），没有任何 result groups，意味着没有压缩发生。（来源：`state/ses_2641ad204ffe1T81UfoNNC6kQC.db`）
- Projection debug 显示所有 3 条消息都是 canonical source，没有 result-group 或 reminder。（来源：`logs/runtime-events.jsonl`）
- "Tool output unavailable (context compacted)" 文本不是我们的插件生成的，在代码中搜索不到。（来源：`grep -r "Tool output unavailable" src/`）
- 本轮已完成：修复了 assistant 消息只有 tool parts 时可见ID丢失的问题，添加了合成 text part 承载可见ID。（来源：`src/runtime/messages-transform.ts:256-265`）
- 本轮已完成：将 debug snapshot 配置从纯环境变量改为配置文件优先。（来源：`src/config/runtime-config.ts`, `runtime-config.jsonc`）
- 所有测试通过（27/27）。（来源：`npm test`）

## 推断与判断

- [高置信] "Tool output unavailable (context compacted)" 是 OpenCode host 生成的占位符，当它检测到某个 tool result 在之前被压缩/删除时自动生成。（依据：文本只出现在 `.in.json` 输入文件中，不在我们的代码中；多个 session 都有相同模式）
- [中置信] 这条占位符消息的 role 从 `user` 变成 `assistant` 可能是因为它没有 message ID，导致 projection 层的某个逻辑将其重建为新消息。（依据：输入消息没有 ID，输出消息有新分配的 ID 且 model 显示为 `opencode-context-compression/projection-replay`）
- [低置信] 当前对这种占位符的处理可能不正确，因为它被再次压缩/替换了，但这可能是预期行为（用户说"或许是 feature"）。（依据：用户的不确定表述）
- [高置信] reminder 未触发是一个独立的问题，需要通过分析 `ses_263feb566ffeznx51TDhMKvMAp.out.json` 来定位。（依据：用户明确指出需要修复）

## 相关上下文入口

- `logs/debug-snapshots/ses_2641ad204ffe1T81UfoNNC6kQC.in.json` 和 `.out.json` — 包含 "Tool output unavailable" 占位符的完整示例
- `logs/debug-snapshots/ses_263feb566ffeznx51TDhMKvMAp.out.json` — reminder 未触发的问题案例
- `src/runtime/messages-transform.ts:191-292` — `projectProjectionToEnvelopes` 函数，负责将 projection 转换为最终消息，包括 role 分配逻辑
- `src/runtime/session-history.ts:85-141` — 读取 host messages 并构建 replayed history 的逻辑，包括对没有 ID 的消息的处理
- `src/projection/rendering.ts:198-227` — `renderOriginalRange` 函数，负责渲染 canonical 消息，包括 role 的传递
- `src/projection/reminder-service.ts` — Reminder 触发逻辑
- `src/config/runtime-config.ts` — Reminder 阈值配置（hsoft, hhard）
- `DESIGN.md:第 10.2 节` — Replacement 渲染规则，包括 delete notice 的定义
- `DESIGN.md:第 5 章` — Visible ID 系统规则

## 项目相关概要

- **Messages Transform Hook**：插件的核心 seam，在 OpenCode 发送请求给模型之前，修改消息列表
  - 输入：OpenCode host 提供的消息列表（`output.messages`）
  - 输出：修改后的消息列表（in-place mutation）
  - Debug snapshot 在 transform 前后各写一次（`.in.json` 和 `.out.json`）
- **Projection 层**：负责根据 canonical history + sidecar state 构建最终的 prompt-visible 消息
  - Canonical 消息：来自 host history，role 应该保持不变
  - Result-group 消息：来自压缩结果，role 硬编码为 `assistant`
  - Reminder 消息：系统插入的提醒，role 为 `system`
- **Visible ID 系统**：每条消息都应该有可见ID前缀，用于模型引用
  - Protected 消息：不可压缩（如 system、短 user 消息）
  - Compressible 消息：可压缩（如长 user、assistant、tool 消息）
  - Referable 消息：压缩结果，可引用
- **Reminder 触发**：基于 token 阈值
  - `hsoft`：软提醒阈值，首次触发
  - `hhard`：硬提醒阈值，强制触发
  - 需要检查为什么在某些情况下未触发

## 约束与边界

- 不要修改 OpenCode host 的行为，我们只能在 messages.transform hook 中处理
- Delete 模式的 result-group 应该是"极简 delete notice"，不带 visible ID（这是设计决策，不是 bug）
- Canonical 消息的 role 应该来自 replayed history，不应该被改变
- 所有测试必须保持通过
- Debug snapshot 功能应该保持可用，用于问题诊断

## 本轮明确避免事项

- 不要假设 "Tool output unavailable" 是我们的插件生成的，它来自 OpenCode host
- 不要在没有理解完整流程的情况下就修改 role 转换逻辑
- 不要把 delete 模式的 "极简 notice" 当作 bug 去修复（这是设计决策）

## 缺失信息 / 待确认输入

- **"Tool output unavailable" 占位符的确切来源**：是 OpenCode host 的哪个模块生成的？在什么条件下生成？
- **为什么这条消息没有 message ID**：是 host 故意不分配，还是某个 bug？
- **为什么 role 从 user 变成了 assistant**：是 projection 层的逻辑问题，还是 session-history reader 的问题？
- **Reminder 未触发的具体原因**：需要分析 `ses_263feb566ffeznx51TDhMKvMAp.out.json` 中的 token 计数、阈值配置、reminder 状态
- **用户期望的行为**：对于 "Tool output unavailable" 占位符，应该保留、删除，还是以其他方式处理？

## 风险与未决问题

- 如果 "Tool output unavailable" 是 OpenCode host 的预期行为，我们的插件可能需要特殊处理这种占位符，避免再次压缩
- 如果没有 message ID 的消息是合法的，我们的 canonical identity service 会抛出错误（第 46-51 行），但实际运行中没有报错，说明这条消息可能走了不同的路径
- Reminder 未触发可能是配置问题、token 计数问题，或者 reminder service 的逻辑问题，需要具体分析
- Debug snapshot 文件可能非常大（如 `ses_2641ad204ffe1T81UfoNNC6kQC.in.json` 有 57KB），包含大量长字符串，需要裁剪工具才能高效分析
- 当前架构存在 contentText 和 parts 数据冗余的问题，可能导致边界情况处理复杂，但重构风险较大，暂时搁置

## 下一步建议的调查方向（非执行指令）

1. 构建 JSON 裁剪工具，用于读取和分析 debug snapshot 文件
2. 使用裁剪工具分析 `ses_263feb566ffeznx51TDhMKvMAp.out.json`，定位 reminder 未触发的原因
3. 在 OpenCode upstream 代码中搜索 "Tool output unavailable"，确认其来源和生成条件
4. 分析为什么没有 ID 的消息能够通过 canonical identity service 的检查
5. 确认用户对 "Tool output unavailable" 占位符的期望处理方式
