# 下一步上下文：eval-prompt-perfection-and-src-fixes

日期：2026-04-12

## 核心目标

在充分通读并彻底消化 `DESIGN.md` 的前提下，完善 `scripts/eval-prompt.ts` 以提供更长、更真实的测试输入，并启用大模型的“High Thinking”模式。基于真实的失败分析，重写 `prompts/compaction.md` 及相关 `src/` 代码，确保模型能够 100% 遵循“用 opaque 包裹不能压缩的内容”这一核心诉求。

## 用户用意猜测

- [高置信] 用户认为当前的 Prompt 契约（`prompts/compaction.md`）本身可能设计得就不好，过于僵化。用户真正的底层诉求非常务实：**“只要能用 opaque 把不能压缩的内容安全包裹并原样保留下来就行”**。
- [高置信] 用户认为当前构造的测试用例输入 Token 太少（约 1000~3000 Tokens），不足以模拟真实的极限长上下文场景，要求进一步增加输入量。
- [高置信] 用户极度重视测试的高效与成本控制，因此要求并发测试（当前设为 10，已写入配置提取），且**如果失败超过 10 个必须立即熔断（Abort）**以节省 API 费用。

## 已确认事实

- **测试结果惨烈**：已编写并运行了并发量为 10 的 `scripts/eval-prompt.ts`，证明当前的 `prompts/compaction.md` 无法让模型保留 `<opaque>` 标签（遇到标签直接丢失，导致早期熔断，成功率为 0%）。（来源：`logs/eval-failures.json`）
- **模型端点已接通**：脚本已成功改为直接从 `/root/_/opencode/config/opencode.jsonc` 中抽取 `google.doro` 和 `google.right` 两家的 flash 模型配置进行轮询调用。
- **随机注入逻辑已实现**：脚本目前会在 5~20 条消息的 Chunk 中，随机挑选 1~8 条长消息注入 `<opaque slot="Sx">`。（来源：`scripts/eval-prompt.ts`）
- **设计优先级最高**：测试代码（如之前修复的 Visible ID 2位后缀 bug 和 Policy Token 换算断言）必须严格遵照 `DESIGN.md` 编写，绝不能照着 `src/` 里的既有实现逆向写测试。

## 推断与判断

- [高置信] 当前模型失败的根因在于 `prompts/compaction.md` 完全缺失对 `<opaque>` 标签行为的强约束指令。大模型将其当作普通冗余文本“压缩”掉了。（依据：`logs/eval-failures.json` 中模型生成的完美总结文本完全不含 XML 标签）
- [中置信] 仅仅修改 Prompt 可能还不够，在超长文本下，可能需要借助模型的深度思考能力（High Thinking）才能保证 XML 标签的绝对完整匹配。

## 相关上下文入口

- `DESIGN.md` — 必须通读的最高契约。特别是关于不可压缩占位符的输入/输出规则。
- `scripts/eval-prompt.ts` — 核心的离线 E2E 测试脚本，下一位 Agent 需要修改它以增加采样长度，并**为 LLM 请求加上 High Thinking 参数**。
- `prompts/compaction.md` — 导致测试全军覆没的罪魁祸首，需要基于“只要能保留 opaque 即可”的务实思路进行大幅度重写。
- `logs/eval-failures.json` — 模型丢失占位符的具体失败样本，用于对比修复前后的效果。
- `/root/_/opencode/config/opencode.jsonc` — 提取 API 密钥与端点 URL 的来源。

## 项目相关概要

- 本插件的核心在于“只读宿主历史、依靠 SQLite 侧车持久化压缩结果、通过 Hook 实时投影”。
- Compaction 流程中，遇到不可压缩的部分会被替换为 `<opaque slot="Sx">` 交给大模型，大模型必须在生成的压缩文本中**一字不差地保留这些 XML 节点**，以便后续还原切分为 Fragments。

## 约束与边界

- **阅读先行**：修改任何 `src/` 或 Prompt 之前，必须先完整通读 `DESIGN.md`。
- **High Thinking 强制启用**：在调用 Flash 模型时，必须在 API 请求中配置并启用 High Thinking（深度思考）模式。
- **并发与熔断**：测试脚本必须保持并发执行（默认 10），且累计失败超过 10 个必须立即 Abort 停止测试。
- **动态长度与多标签**：注入的 opaque 标签必须保持 1~8 个的随机数量，测试文本要有长有短，且接下来需要进一步拉大输入文本的长度。

## 本轮明确避免事项

- **切忌教条主义**：不要死守原有的 `prompts/compaction.md` 模板结构，如果它不好用，直接围绕“包裹不能压缩的内容”这个核心诉求去重构它。
- **切忌测试逆向依赖**：不要看着 `src/` 里的实现去写或改测试。测试只对 `DESIGN.md` 负责。
- **切忌漏掉 Thinking**：不要在普通的 API 调用下死磕 Prompt，务必加上 High Thinking 配置。

## 缺失信息 / 待确认输入

- 暂不清楚在 `opencode.jsonc` 的 Gemini Flash (doro/right) 端点中，启用 High Thinking 的具体 JSON Payload 字段格式（是 `thinkingConfig` 还是特定的 `model` 后缀名），需要查阅 API 文档或探测。
- 还不确定 `DESIGN.md` 中是否隐藏了其他导致当前实现缺陷的细节（需全面通读排查）。

## 风险与未决问题

- 大幅增加输入上下文长度并开启 High Thinking 后，API 的响应时间会显著增加，可能会触发当前的 Timeout 机制，需要注意脚本中的超时设置。
- 模型在 High Thinking 模式下可能会输出大量思维过程（Thinking Process），需要确保在解析结果时能正确剥离思维过程，只提取最终的 `content`。
