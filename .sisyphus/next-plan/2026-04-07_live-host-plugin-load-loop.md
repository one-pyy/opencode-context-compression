# 下一步上下文：live-host-plugin-load-loop

日期：2026-04-07

## 核心目标

让 `opencode-context-compression` 插件在真实 OpenCode 宿主中稳定加载，并在此基础上持续进行真实 live test、重复运行、提供最新报错信息与现场产物；在插件尚未成功加载之前，不把宿主本身能回答问题误写成插件行为已被验证。

## 用户用意猜测

- [高置信] 用户当前最关心的是**持续实测 + 持续回报最新真实报错**，而不是由当前代理做定位、修复或测试套件回归。（依据：用户原话“不要整天跑test，你只负责实际测试”“修了，再试试”“再泡泡看”）
- [高置信] 用户希望未来代理把测试流程本身表达清楚，但保持为上下文说明，不要写成机械执行清单；同时把限制写在文件前部，避免后续代理重复犯同样的方向性错误。（依据：用户原话“你需要提供测试代码的流程，相关限制可以补到最开始的文件中”）
- [中置信] 用户接受当前阶段反复看到“新一层加载错误”，只要这些错误来自真实宿主加载路径，而不是仓库内部测试环境。（依据：用户持续提供小兼容修复并要求再次实测）

## 已确认事实

- `DESIGN.md` 与 `docs/agent-live-test-guide-with-mitmproxy.zh.md` 已被完整阅读，真实会话主流程要求固定模型为 `big pickle`，且文档强调联合证据而非单看抓包或单看日志。（来源：`DESIGN.md`，`docs/agent-live-test-guide-with-mitmproxy.zh.md`）
- OpenCode 当前安装可用 `opencode/big-pickle`，并且切换临时配置文件的环境变量是 `OPENCODE_CONFIG`。（来源：`opencode models opencode`，`opencode debug config`，以及本轮外部资料核对结果）
- 仅用 `OPENCODE_CONFIG` 不足以屏蔽全局插件；在本仓库里，只有同时使用隔离 `HOME=/root/_/opencode/opencode-context-compression/.tmp/opencode-home` 与本地 `OPENCODE_CONFIG=/root/_/opencode/opencode-context-compression/.tmp/opencode.context-compression.test.jsonc` 时，`opencode debug config` 才显示只加载本插件。（来源：隔离 HOME 后的 `opencode debug config` 输出）
- 已存在一个只加载本插件、禁用内建 compaction 的临时配置文件：`/root/_/opencode/opencode-context-compression/.tmp/opencode.context-compression.test.jsonc`。（来源：该文件内容与 `opencode debug config` 输出）
- seam probe 在仓库本地 harness 下是通过的，且能写出 `chat.params`、`experimental.chat.messages.transform`、`tool.execute.before` 的观测日志。（来源：`npm run probe:seams` 输出与 `logs/seam-observation.jsonl` 内容）
- 用户已经针对真实宿主兼容性做过两轮小修复：
  - `src/config/runtime-config.ts` 的 `jsonc-parser` import 由 named import 改为 namespace import，并增加 `formatParseErrorCode(...)` 兜底逻辑。（来源：用户原话）
  - `src/token-estimation.ts` 的 `tiktoken` import 由 named import 改为 namespace import。（来源：用户原话）
- 真实宿主报错链路已经发生过三段变化，且每次都是通过隔离宿主下的 `opencode run --print-logs` 观察到：
  - 曾出现 `Export named 'printParseErrorCode' not found ... jsonc-parser/lib/umd/main.js`。（来源：早先 `--print-logs` 实测输出）
  - 后来出现 `Export named 'encoding_for_model' not found ... tiktoken/tiktoken.cjs`。（来源：后续 `--print-logs` 实测输出）
  - 当前最新阶段，真实宿主仍失败，但错误已变为 `Plugin export is not a function`。（来源：最新两次 `opencode --print-logs --log-level DEBUG run ...` 输出）
- 当前最新两次真实宿主最小复现实测都显示：
  - OpenCode 确实尝试加载 `file:///root/_/opencode/opencode-context-compression/src/index.ts`
  - 失败发生在 `service=plugin ... loading plugin` 阶段
  - 宿主会话仍会创建成功并继续回答 `ok`
  - 但 repo-owned live artifacts 不会出现。（来源：最新 DEBUG 日志、`opencode export` 输出、文件存在性检查）
- 目前最新两次真实宿主的会话 ID 分别包括：
  - `ses_29a3083d7ffeH5Ihycw4ObRD12`
  - `ses_29a2e3f57ffelKCDtAO57nO8cY`
  它们都来自“插件加载失败但宿主会话照常继续”的场景。（来源：`opencode run --print-logs` 与 `opencode export <session-id>`）
- 当前用于后续 live test 的小 payload 已准备好：
  - `live-runtime-proof/random-payload-5k-tokens.txt`
  - 大小 `7000` chars
  - 近似 token 数 `4603`
  这个尺寸是按用户纠正后的要求准备的，不再使用超大 payload。（来源：文件生成输出与本地 token 估算输出）
- 为绕开真实 OpenCode+Bun 宿主中的 tokenizer 依赖兼容问题，运行时 token estimation 已改为 repo-owned `chars / 4` 近似值，不再使用 `tiktoken`、`js-tiktoken` 或 `js-tiktoken/lite`。（来源：实现侧最新决策与代码改动）
- 已确认的 tokenizer 宿主兼容失败链路包括：`tiktokenModule.get_encoding is not a function`、`Missing 'default' export in module '/root/_/opencode/opencode-context-compression/node_modules/base64-js/index.js'`、以及 `require() async module ".../js-tiktoken/dist/index.cjs|lite.cjs" is unsupported. use "await import()" instead.`；这些尝试均未形成新的 seam/state artifact。（来源：多轮真实宿主 `--print-logs` 结果）

## 推断与判断

- [高置信] 当前阶段的主问题已经从具体依赖 named import 兼容性，推进到了**插件入口导出形态 / 宿主插件装载契约**这一层；因为最新宿主错误不再指向某个三方包符号，而是直接说 `Plugin export is not a function`。（依据：最新 `--print-logs` DEBUG 输出）
- [高置信] 在这个错误被消掉之前，继续进行同一 `big-pickle` 会话里的多轮读取没有验证价值，因为宿主本身的回答不能证明插件真实进入了 seam / sidecar / reminder / gate 路径。（依据：当前无 `logs/seam-observation.jsonl`、无 `runtime-events.jsonl`、无 state DB、无 debug snapshot）
- [高置信] 用户不希望当前代理做“顺手查根因 / 顺手修复 / 顺手跑测试套件”的扩展动作；未来代理应把自己的职责收敛为**重复运行真实宿主、提供最新错误、记录现场**。（依据：用户原话“不要整天跑test，你只负责实际测试”“如果在插件确定能起来的情况下出了问题，你只需要报告问题即可”）
- [中置信] 用户口中的“提供测试代码的流程”更像是要求把**真实测试流的上下文结构**写清楚，而不是要求把仓库测试文件全部枚举执行。（依据：当前会话里用户多次强调“实际测试”而非测试套件）
- [中置信] 如果后续某次真实宿主终于加载成功，用户期望的是立即转入“小 payload + 同会话多轮重复读取 + 只汇报现象”的节奏，而不是重新回到大 payload 或测试套件验证。（依据：用户关于 5000 token、重复读取、只报告问题的纠正）
- [高置信] 用户已经接受 token 估算从 tokenizer 精确计数降级为 repo-owned 近似值，只要它不再阻断真实宿主链路即可；当前阶段的首要目标是让插件稳定运行，而不是维护 tokenizer 精确性。（依据：用户原话“记录这个问题，然后我们切成字符/4.不要tiktoken了”）

## 相关上下文入口

- `DESIGN.md` — 当前插件的权威设计契约；尤其是 sidecar、lock、reminder、projection、truth boundary 的定义都在这里。
- `docs/agent-live-test-guide-with-mitmproxy.zh.md` — 真实 live test 的执行手册；说明了需要的联合证据面、固定模型、日志路径和 sidecar 检查方式。
- `docs/live-verification-with-mitmproxy-and-debug-log.zh.md` — 更保守的真相边界说明；强调真实会话里适合证明什么、不适合夸大什么。
- `.tmp/opencode.context-compression.test.jsonc` — 当前 live test 专用临时 OpenCode 配置，只显式加载本插件并禁用内建 compaction。
- `.tmp/opencode-home/` — 隔离宿主 HOME；未来代理若继续真实宿主验证，这个路径是避免全局插件污染的关键上下文。
- `src/index.ts` — 当前宿主日志显示被直接加载的插件入口文件；最新宿主错误围绕它的 export 形态展开。
- `src/config/runtime-config.ts` — 用户已做 `jsonc-parser` 兼容修复的位置；此前曾是第一层真实宿主加载错误的触发点。
- `src/token-estimation.ts` — 用户已做 `tiktoken` 兼容修复的位置；此前曾是第二层真实宿主加载错误的触发点。
- `src/token-estimation.ts` — 当前已切换为 repo-owned `chars / 4` 近似估算；这里记录了放弃 tokenizer 依赖后的运行时口径。
- `live-runtime-proof/random-payload-5k-tokens.txt` — 当前后续真实多轮会话应优先使用的小 payload，而不是超大文件。
- `logs/seam-observation.jsonl`、`logs/runtime-events.jsonl`、`logs/debug-snapshots/`、`state/` — 真实插件成功加载后必须观察的 repo-owned live artifacts；当前最新实测里均未形成有效现场。
- `opencode run --print-logs --log-level DEBUG ...` 的宿主输出 — 当前最关键的真实证据来源；直接显示插件装载阶段的错误文本。

## 项目相关概要

- 这个仓库实现的是 OpenCode 会话上下文压缩插件，核心运行面不是普通应用逻辑，而是通过宿主插件 seam 介入真实会话路径，关键 seam 包括 `chat.params`、`experimental.chat.messages.transform`、`tool.execute.before`。
- 真实测试流的结构不是“跑仓库测试文件”，而是围绕**宿主加载 → 插件入口是否成功注册 → live artifacts 是否出现 → 同一会话里多轮重复读取 payload 是否开始触发提醒/投影/sidecar 演化**这一条线展开。
- 当前主题只聚焦在“真实宿主能否把插件加载起来，并持续输出下一层真实错误”。设计层、依赖层、修复方案层都不是当前代理的职责中心。

## 约束与边界

- 真实测试固定模型保持为 `opencode/big-pickle`，不要在同一条主测试会话里切模型。（来源：`docs/agent-live-test-guide-with-mitmproxy.zh.md`）
- payload 不要再做超大文件；当前用户明确接受并偏好约 `5000 token` 量级文件，通过**同一会话重复读取**去逐步逼近 `hsoft=30000`、`hhard=70000`。（来源：用户原话“5000个token的文件一次一次读就好了，我们的配置不是30000/70000吗？记一下”）
- 当前代理只负责**不断运行与提供报错信息**，不负责修复、不负责大规模定位、不负责反复跑测试套件。（来源：用户原话）
- 如果未来插件已经确定能加载起来，而之后出现功能问题，当前代理只需要报告现象，不延伸做定位/修复。（来源：用户原话“如果在插件确定能起来的情况下出了问题，你只需要报告问题即可，定位和修复有另外的ai负责”）
- 不要把宿主能回答 `ok`、能创建 session、或出现 provider 层 `too_many_requests`，误写成插件加载成功；当前 session 回答能力和插件加载成功是分离的。（来源：最新 DEBUG 日志）

## 本轮明确避免事项

- 不要再把工作重心拉回仓库测试套件、typecheck 或 e2e 自动化；用户已经明确纠正过这一点。（来源：用户原话“不要整天跑test，你只负责实际测试”）
- 不要在插件尚未成功加载前继续堆多轮 live 会话读取；这会制造宿主层面的噪音，但不会增加插件层面的有效证据。（来源：当前多轮前即被加载错误阻断）
- 不要把“已绕过某个旧错误”描述成“插件已经加载成功”；目前只是报错链路前移，最新错误仍然阻断加载。（来源：连续三阶段宿主报错演化）
- 不要把“提供测试代码的流程”误解成“写一份命令式步骤清单”；用户现在要的是延续上下文与限制，而不是操作手册风格的执行卡片。（来源：本次 `/next-plan` 触发场景）

## 缺失信息 / 待确认输入

- 还缺一份来自修复侧 AI 的明确说明：`Plugin export is not a function` 这一层是否已经有假设方向、涉及哪些文件、是否仍围绕 `src/index.ts` 的默认导出形态。（这会影响未来代理对“继续重复运行”与“等待修复”的节奏判断）
- 还缺一次真实宿主中**插件成功加载**的正向信号样本；在没有这个样本前，后续代理只能继续做“报错是否前移/变化”的负向验证。
- 还缺用户对“相关限制可以补到最开始的文件中”的具体承载位置偏好；当前已写入本上下文文件，但尚不确定用户是否还希望同步补充到其他顶层文档或提示文件。

## 风险与未决问题

- 当前宿主日志已经到达一个更抽象的错误层：`Plugin export is not a function`。这类错误可能意味着入口模块导出形态、宿主装载协议、构建/转译结果或 TS/ESM 互操作仍存在问题；但当前代理职责不应越界为修复定位。
- tokenizer 依赖这条线已经做过三轮收敛尝试（`tiktoken`、`js-tiktoken` full、`js-tiktoken/lite`），但都卡在宿主模块加载兼容层；如果未来有人重新尝试 tokenizer 包，应把它视为新的技术方案探索，而不是沿着本轮旧链路继续小修小补。
- 真实宿主日志在 plugin loading 失败时不给更多 stack trace，因此未来代理需要接受“每一轮只能拿到一层新的真实错误文本”这一现实，而不是指望宿主直接吐出完整根因。
- provider 层日志里间歇出现 `too_many_requests`，但当前它不是主问题，也不能盖过 plugin loading failure；未来代理应避免把注意力转移到 provider 限流上，除非插件已经成功加载。
- 如果后续某次修复让插件终于加载成功，测试节奏会从“宿主加载探测”切换到“同会话多轮读取 + repo-owned artifacts 观察”，这是一个明显的阶段切换点，未来代理需要及时调整口径，避免继续停留在加载层错误收集。
