# 下一步上下文：plugin-live-loading-feedback-loop

日期：2026-04-07

## 核心目标

让 `opencode-context-compression` 插件在真实 OpenCode 宿主里稳定加载并真正进入执行面，使测试员后续基于同一会话的多轮 live 验证能够观察到 repo-owned artifacts（seam log、runtime log、sidecar DB、debug snapshots、lock 等）以及与 `DESIGN.md` 对齐的真实运行时行为，而不是只看到宿主本身的正常对话响应。

## 用户用意猜测

- [高置信] 用户真正关心的是“插件在真实宿主里跑起来，并能持续根据测试员反馈收敛问题”，而不是仅在仓库本地 typecheck 或 hermetic tests 中看起来正确。（依据：用户多次强调由测试员在真实宿主反馈问题，并要求“不断根据测试员反馈修代码”）
- [高置信] 用户希望后续工作模式是反馈驱动的小步修复，而不是大范围重构或重新设计系统边界。（依据：`接下来，工作就是不断根据测试员反馈修代码`）
- [中置信] 用户对“测试代表什么”非常敏感，更重视真实宿主验证与 design 对齐，不接受用 implementation-coupled 测试替代 live proof。（依据：此前多次纠正“测试可能后期要改”“完全贴合 design，而不是测试”）

## 已确认事实

- 权威设计基线是 `DESIGN.md`，并已完整阅读；审计基线是 `docs/code-audit-against-design-2026-04-06.md` 与 `docs/old-design-compatibility-risk-checklist-2026-04-06.md`。（来源：`DESIGN.md`、`docs/code-audit-against-design-2026-04-06.md`、`docs/old-design-compatibility-risk-checklist-2026-04-06.md`）
- 已完成的主实现修正包括：
  - send-entry gate 接到 `experimental.chat.messages.transform` 最前面；（来源：`src/runtime/plugin-hooks.ts`、`src/runtime/messages-transform.ts`、`src/runtime/default-plugin-services.ts`）
  - replay 中失败的 `compression_mark` tool 结果保留为普通可见 tool 消息，只让成功 `markId` 进入 mark 语义系统；（来源：`src/runtime/session-history.ts`）
  - replacement/gap 渲染改为按覆盖树递归渲染 gap，而不是父结果存在时直接回原文；（来源：`src/projection/rendering.ts`）
  - scheduler readiness 改成基于未压原始 token，而不是 mark count；（来源：`src/runtime/chat-params-scheduler.ts`）
  - delete 的 execution/build 阶段 re-gate 已移除；（来源：`src/compaction/transport/request.ts`、`src/compaction/transport/errors.ts`）
  - compaction execution 链上的 `allowDelete` 包袱已进一步移除，不再出现在 `CompactionBuildInput` / transport request 里；（来源：`src/compaction/types.ts`、`src/compaction/replay-run-input.ts`、`src/compaction/input-builder.ts`、`src/compaction/transport/types.ts`、`src/compaction/transport/request.ts`、`src/compaction/transport/scripted.ts`）
- 已删除一批被认定为 design-misaligned 或 implementation-coupled 的测试：
  - `tests/e2e/runtime/chat-params-scheduler.test.ts`
  - `tests/e2e/interfaces/internal-module-contracts.test.ts`
  - `tests/e2e/runtime/transport-call-recording.test.ts`
  - `tests/e2e/compact-success/full-success-path.test.ts`
  - `tests/e2e/interfaces/chat-params-narrowing.test.ts`
  - `tests/e2e/interfaces/runtime-config-contract.test.ts`
  （来源：文件删除记录；当前工作树状态）
- 当前仍保留并通过过的本地针对性验证主要围绕 shipped path / recovery / safe transport / projection replay，而不是 live 宿主联合验证。（来源：本轮多次本地命令输出：`npm run typecheck` 与若干 `node --import tsx --test ...`）
- 真实宿主验证已经连续暴露三层加载期问题，并且每次都发生在 plugin loading 阶段而不是运行中间阶段：
  - 第一层：`jsonc-parser` 的 `printParseErrorCode` named import 互操作失败；（来源：测试员反馈原话）
  - 第二层：`tiktoken` 的 `encoding_for_model` named import 互操作失败；（来源：测试员反馈原话）
  - 第三层：当前最新错误是 `Plugin export is not a function`；（来源：测试员反馈原话）
- 针对前两层加载问题，已经做过两次兼容修复：
  - `src/config/runtime-config.ts` 改成 `import * as JsoncParser from "jsonc-parser"`，并对 `printParseErrorCode` 做了本地兜底；（来源：`src/config/runtime-config.ts`）
  - `src/token-estimation.ts` 改成 `import * as Tiktoken from "tiktoken"`，并通过 `Tiktoken.encoding_for_model(...)` / `Tiktoken.get_encoding(...)` 调用；（来源：`src/token-estimation.ts`）
- 针对第三层错误，已做入口形状兼容修复：
  - `src/index.ts` 现在同时 `export default plugin` 与 `export const server: Plugin = plugin`；（来源：`src/index.ts`）
  - `tests/e2e/interfaces/plugin-hooks-contract.test.ts` 增加了 `server` 与 `default` 同为函数且等价的断言；（来源：`tests/e2e/interfaces/plugin-hooks-contract.test.ts`）
- `@opencode-ai/plugin` 当前安装版本的类型里存在 `PluginModule = { id?: string; server: Plugin; tui?: never }`，这为宿主可能按 `module.server` 取插件入口提供了强线索。（来源：`node_modules/@opencode-ai/plugin/dist/index.d.ts`）
- 参考插件 `~/_/projects/opencode-dynamic-context-pruning/index.ts` 的入口主要表现为单一 plugin 入口文件，核心导出是 plugin 函数，且没有把一组运行时无关的辅助导出混在入口文件里。（来源：`/root/_/projects/opencode-dynamic-context-pruning/index.ts`）
- 测试员最近一次真实宿主反馈中，OpenCode 在 `--print-logs --log-level DEBUG` 下仍只给出这一层最底错误信息：
  - `INFO ... service=plugin path=file:///root/_/opencode/opencode-context-compression/src/index.ts loading plugin`
  - `ERROR ... service=plugin path=file:///root/_/opencode/opencode-context-compression/src/index.ts error=Plugin export is not a function failed to load plugin`
  宿主不会再提供更细的 stack trace 或 loader 诊断。（来源：测试员原话）
- 在这个错误出现时，宿主会话本身仍然会成功创建并返回普通响应，因此“会话能跑”不能证明插件已进入执行面。（来源：测试员原话）

## 推断与判断

- [高置信] 后续工作的主问题已经从 design 语义实现偏差，转移到“真实宿主如何消费插件入口模块”的兼容性收敛。（依据：最近几轮 live 失败都停留在 plugin loading 阶段，且每次都是模块形状/导入互操作问题）
- [高置信] 在拿到真实宿主成功加载之前，继续堆多轮 live 会话不会产生有效验证价值，因为缺的不是行为覆盖，而是插件根本没进入执行路径。（依据：测试员多次明确说明 repo-owned live artifacts 根本没有建立）
- [中置信] `server` 导出大概率是当前最值得验证的入口兼容点，因为 SDK 类型显式存在 `PluginModule.server`，而宿主报错正好是“Plugin export is not a function”。（依据：`node_modules/@opencode-ai/plugin/dist/index.d.ts` + 最新宿主错误）
- [中置信] 入口文件越纯，越有利于避开宿主 loader 的边缘行为；如果后续仍失败，下一层嫌疑会落到“宿主要求整个模块对象形状，而不是 default/server 二选一”或“源码直载 `src/index.ts` 与编译后入口的处理差异”。（依据：参考插件入口形态 + 当前使用的是 `file:///.../src/index.ts`）
- [中置信] 现阶段不宜再把大量精力投入测试体系分层清理，除非它阻碍当前宿主加载问题的判断；真正的节拍仍应以测试员 live 反馈为主。（依据：用户当前明确要求的工作模式）

## 相关上下文入口

- `src/index.ts` — 当前插件入口；最近一次针对 `Plugin export is not a function` 的兼容修复就在这里。
- `src/config/runtime-config.ts` — `jsonc-parser` 兼容修复已落在这里；如果真实宿主再次报新的 loader 级错误，这里仍是高相关入口之一。
- `src/token-estimation.ts` — `tiktoken` 兼容修复已落在这里；此前真实宿主在这里卡过加载。
- `src/runtime/plugin-hooks.ts` — shipped path 的 hook 入口与 send-entry gate wiring 在这里；一旦插件成功加载，真实 seam 行为会先受这里影响。
- `src/runtime/default-plugin-services.ts` — 默认 runtime seam services、send-entry gate、scheduler、sidecar 读写入口都在这里。
- `src/runtime/session-history.ts` — replay 中错误 tool 调用保留为可见消息的关键实现点。
- `src/projection/rendering.ts` — replacement/gap 渲染与 suppression 边界修正点。
- `src/runtime/chat-params-scheduler.ts` — marked-token readiness 逻辑入口；如果 live path 成功接通，这里会影响 scheduler metadata 与调度时机。
- `node_modules/@opencode-ai/plugin/dist/index.d.ts` — 当前宿主插件 SDK 的 `Plugin` / `PluginModule` 类型契约依据。
- `/root/_/projects/opencode-dynamic-context-pruning/index.ts` — 参考插件入口形态对照点。
- `docs/agent-live-test-guide-with-mitmproxy.zh.md` — 测试员执行 live 验证所遵循的流程与 artifact 期待值来源。
- `tests/e2e/interfaces/plugin-hooks-contract.test.ts` — 当前对入口 `default` / `server` 双导出的本地断言位置。

## 项目相关概要

- 这是一个 OpenCode 上下文压缩插件，核心语义来自 `DESIGN.md`：宿主历史是唯一真相源，SQLite 是 sidecar，所有模型可见改写都发生在 `experimental.chat.messages.transform`，scheduler 只做窄调度缝。
- 当前仓库已经做过多轮 design 收敛，许多 blocker 已从“运行时语义错误”变成“真实宿主加载兼容未打通”。因此当前最关键的系统边界不是 compaction 细节，而是“插件入口 -> 宿主 loader -> hooks 真正注册成功”。
- 只有当插件在真实宿主里加载成功，后面的 seam log、runtime log、sidecar DB、locks、debug snapshots、mark replay、replacement、delete admission 等联合验证才有意义；否则宿主只是在没有插件参与的情况下正常回答。

## 约束与边界

- 继续以 `DESIGN.md` 为权威语义，不要为了哄现有测试或局部 harness 行为而回退设计收敛。
- 当前工作重心是宿主加载兼容与测试员反馈闭环，不是再次大范围重构 projection / scheduler / compaction 设计。
- 不要把“宿主会话能返回回答”误写成“插件 live 验证通过”。repo-owned artifacts 不出现时，live proof 仍然不成立。
- 不要默认 OpenCode 宿主会提供更多插件 loader stack trace；测试员已经确认日志粒度到此为止。
- 只要插件还没成功进入真实执行面，就不要把后续多轮读取测试结果当成插件行为证据。

## 本轮明确避免事项

- 不要再把“测试通过”当成“已经贴合 design”的充分证据；用户明确纠正过这一 framing。（来源：用户原话“无关测试，你应当完全贴合design，而不是测试。测试可能后期要改的”）
- 不要在分析阶段把 implementation-coupled 测试继续当作 design proof；此前已经据此删除过多条偏移测试，用户也接受这种处理。（来源：本轮删除记录与用户确认）
- 不要在测试员已经说明“只做宿主验证、不继续堆会话”的情况下，再推动无效 live 会话累积。（来源：测试员最近两次反馈原话）
- 不要假设 `import * as` 一定万能；用户专门问过这点，当前只是按其明确要求临时采用该修法。（来源：用户原话“每次都import *安全吗？是否有别的修复方案？”与“好吧，用import * as修一下”）

## 缺失信息 / 待确认输入

- 仍缺最新一次真实宿主复验结果：`src/index.ts` 同时导出 `default` 与 `server` 之后，`Plugin export is not a function` 是否已经消失。这个结果会直接决定是否继续看入口协议，还是转向下一层加载兼容。（来源：当前会话尚未收到测试员对这一版修复的反馈）
- 仍缺宿主 loader 对插件模块期望的确切协议说明；目前只能从 SDK 类型和错误现象反推，不能从宿主日志直接确认它究竟取 `default`、`server` 还是整个模块对象。（来源：测试员原话“没有额外 stack trace、没有模块内部导出列表、也没有更细的 loader 诊断”）
- 如果 `server` 导出后仍失败，仍缺一份“宿主是否要求编译后入口而非源码 `src/index.ts`”的确认信息。当前 live guide 使用的是源码路径，但尚无宿主官方细则在本会话内落地。（来源：`docs/agent-live-test-guide-with-mitmproxy.zh.md` 使用 `src/index.ts`，但真实 loader 行为未被进一步说明）

## 风险与未决问题

- 如果 `server` 导出仍然不能让宿主接受插件入口，下一层问题可能是宿主对插件模块期望的是更完整的 `PluginModule` 对象结构，而不是“模块里存在一个 `server` 函数”这么简单。
- 另一类未决风险是：源码直载 `src/index.ts` 与编译后 `dist/index.js` 的宿主处理路径可能不同；如果宿主 loader 对源码 TS 模块有特殊包装，当前入口形态修复未必足够。
- 由于宿主不提供更细日志，后续若再次失败，诊断成本会主要落在“通过最小形状试探反推 loader 预期”，而不是直接看 stack trace。
- 当前仓库里仍有部分测试带 implementation regression / harness coverage 色彩；这不是当前主 blocker，但未来如果有人误把这些测试重新当作 design proof，可能再次干扰判断节奏。
