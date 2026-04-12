# 下一步上下文：build-first-char4-live-host-success

日期：2026-04-07

## 核心目标

在真实 OpenCode+Bun 宿主中继续调试 `opencode-context-compression` 插件的实际行为，基于当前已经打通的 build-first 运行路径和 repo-owned `chars / 4` token 估算，进一步验证 reminder / projection / sidecar / mark replay 等插件语义，而不要再把时间耗在 tokenizer 依赖兼容问题上。

## 用户用意猜测

- [高置信] 用户当前最关心的是“插件已经能在真实宿主里跑起来之后，继续调试插件本身的行为”，而不是继续围绕 `tiktoken` / `js-tiktoken` 做兼容性缠斗。（依据：用户原话“无所谓估算好不好，接下来要继续调试插件。做next_plan”）
- [高置信] 用户已经接受 token 估算精度不是当前优先级，只要真实宿主主链路可运行即可；运行稳定性优先于 tokenizer 精确性。（依据：用户原话“记录这个问题，然后我们切成字符/4.不要tiktoken了”“无所谓估算好不好”）
- [高置信] 用户仍然偏好“修一次 → 真实宿主测一次”的节奏，真实证据优先于本地测试套件叙事。（依据：本轮多次要求继续跑真实宿主，且此前明确反感“整天跑 test”）

## 已确认事实

- 当前 build-first 路径已建立：`package.json` 增加了 `build`、`test:dist-entry`、`probe:seams` 三个脚本，测试与 probe 已围绕 `dist/index.js` 工作。（来源：`package.json`）
- 构建配置已独立收敛到 `tsconfig.build.json`，只编译 `src/**/*.ts` 到 `dist/`，并打开 `sourceMap` 与 `inlineSources` 以保留调试可读性。（来源：`tsconfig.build.json`）
- 本地真实宿主配置已切到 build 产物：`.tmp/opencode.context-compression.test.jsonc` 中的插件入口是 `/root/_/opencode/opencode-context-compression/dist/index.js`。（来源：`.tmp/opencode.context-compression.test.jsonc`）
- `src/token-estimation.ts` 已完全移除 `tiktoken` / `js-tiktoken` / `js-tiktoken/lite` 依赖，当前运行时 token 估算是 repo-owned `chars / 4`，并将 `source` 标记为 `character-approximation`。（来源：`src/token-estimation.ts`）
- 文档已同步更新：`docs/agent-live-test-guide-with-mitmproxy.zh.md` 不再建议使用 `tiktoken` 做 live test 粗测，而是明确改用 `chars / 4` 并记录这是“近似 token 数”。（来源：`docs/agent-live-test-guide-with-mitmproxy.zh.md`）
- tokenizer 宿主兼容失败链路已经明确记录：`tiktokenModule.get_encoding is not a function`、`Missing 'default' export in module '/root/_/opencode/opencode-context-compression/node_modules/base64-js/index.js'`、以及 `require() async module ".../js-tiktoken/dist/index.cjs|lite.cjs" is unsupported. use "await import()" instead.`。（来源：`.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md`）
- 本地验证链已通过：`npm run build`、`node --import tsx --test tests/e2e/runtime/shipped-runtime-regressions.test.ts tests/e2e/interfaces/plugin-hooks-contract.test.ts tests/e2e/interfaces/prompt-resolution.test.ts`、`npm run probe:seams` 均已通过。（来源：本轮命令输出）
- build-first 的 dist 入口形态有专门冒烟测试，确认 `dist/index.js` 导出了 `{ id, server }` 且能返回 `chat.params`、`experimental.chat.messages.transform`、`tool.execute.before` hooks。（来源：`tests/e2e/runtime/build-first-entry.test.ts`）
- 最新一次真实宿主成功会话的 session id 是 `ses_298ceb4bfffebFFJ0M7uLYD0bC`。（来源：测试 agent 对 `bg_de14a48f` 的结果汇报）
- 在该成功会话中，真实宿主成功加载了 `dist/index.js`，未再出现任何 tokenizer 相关 plugin-load error。（来源：测试 agent 对 `bg_de14a48f` 的结果汇报）
- 同一成功会话中，`logs/seam-observation.jsonl` 从 3 行增长到 12 行，新增条目包含 `ses_298ceb4bfffebFFJ0M7uLYD0bC`，且至少出现了 `tool.execute.before` 的 `compression_mark` 观测。（来源：测试 agent 对 `bg_de14a48f` 的结果汇报）
- 同一成功会话中，`state/ses_298ceb4bfffebFFJ0M7uLYD0bC.db` 以及对应的 `-shm` / `-wal` 文件已出现，说明 sidecar DB 在真实宿主中已经落盘。（来源：测试 agent 对 `bg_de14a48f` 的结果汇报）
- 同一成功会话中，宿主最终给出了中文回答“这个文件的内容几乎是无法读取的乱码/噪声文本……”，说明插件不只是加载成功，而是主链路已经走到了模型响应阶段。（来源：测试 agent 对 `bg_de14a48f` 的结果汇报）

## 推断与判断

- [高置信] 当前阶段已经跨过了“插件起不来”的分水岭；接下来主要应调试的是插件行为正确性与阈值效果，而不是宿主对第三方 tokenizer 包的兼容性。（依据：真实宿主成功加载 `dist/index.js`，并形成 seam/state artifact）
- [高置信] `chars / 4` 方案虽然是近似值，但已经足够支撑 reminder / compaction 阈值的继续调试，因为用户明确表示不在乎估算是否精确，且真实宿主主链路已恢复。（依据：用户原话 + 最新成功 live host 结果）
- [中置信] 当前会话里模型返回“乱码/噪声文本”并不说明插件错误，更可能只是 payload 本身刻意随机，导致模型无法做有意义摘要；因此后续调试重点应放在 seam / state / visible id / mark 行为，而不是回答内容质量。（依据：`live-runtime-proof/random-payload-5k-tokens.txt` 的用途与最新中文回答现象）
- [中置信] 下一阶段最可能暴露的问题将从“依赖加载失败”切换为“阈值触发不符合预期”“投影行为不一致”“sidecar / mark replay 状态不如设计所述”这类业务语义问题。（依据：当前成功已覆盖 build/runtime 加载层，未决部分主要剩行为验证）

## 相关上下文入口

- `src/token-estimation.ts` — 当前 token 估算的唯一实现，已改为 repo-owned `chars / 4`。
- `package.json` — build-first 工作流入口；确认 `build`、`test:dist-entry`、`probe:seams` 的当前脚本形态。
- `tsconfig.build.json` — `dist/` 生成路径与 sourcemap 策略。
- `.tmp/opencode.context-compression.test.jsonc` — 真实宿主当前实际加载的插件路径，已指向 `dist/index.js`。
- `tests/e2e/runtime/build-first-entry.test.ts` — dist 入口契约冒烟测试；确认 build 产物导出形态。
- `scripts/run-seam-probe.mjs` — 本地 probe 现在已走 `dist/index.js`，可作为本地行为回归入口。
- `docs/agent-live-test-guide-with-mitmproxy.zh.md` — 当前 live test 手册；token 近似计数口径、联合证据面、固定模型约束都在这里。
- `.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` — tokenizer 依赖失败链路和 build-first 之前的 live host 失败上下文。
- `logs/seam-observation.jsonl` — 最新真实宿主 seam 证据所在；已有 `ses_298ceb4bfffebFFJ0M7uLYD0bC` 相关新增条目。
- `state/ses_298ceb4bfffebFFJ0M7uLYD0bC.db` — 最新真实宿主成功会话的 sidecar DB，可直接检查 schema 与运行时结果。
- `live-runtime-proof/random-payload-5k-tokens.txt` — 当前真实宿主多轮读取所用的小 payload。

## 项目相关概要

- 这是一个 OpenCode server plugin，核心运行链路经过 `chat.params`、`experimental.chat.messages.transform`、`tool.execute.before` 三个 seam，对宿主会话做上下文压缩相关改写与调度。
- 当前运行时边界已经从“宿主直接加载 TS 源码”切换到“宿主加载 `dist/index.js` 构建产物”，本地源码仍是事实来源，但真实宿主验证现在以 build 产物为准。
- Sidecar 仍按插件根目录相对路径落在 `state/`、`logs/`、`locks/` 等 repo-owned 位置；当前已经证明真实宿主会把 DB 写到这个 repo-owned `state/` 下。
- 当前 token 估算不再依赖外部 tokenizer 包，运行时只保留 repo-owned 字符近似值；这意味着后续行为差异更可能来自业务逻辑本身，而非第三方 token 包兼容性。

## 约束与边界

- 不要重新引入 `tiktoken`、`js-tiktoken` 或 `js-tiktoken/lite` 到运行时主链路；这一轮已经明确验证它们会在真实 OpenCode+Bun 宿主里重新引入 loader 风险。
- 真实宿主测试继续固定模型为 `opencode/big-pickle`，并继续使用隔离 `HOME` + `OPENCODE_CONFIG` 的方式运行。
- 用户当前不关心 token 估算是否精确，只关心插件行为是否继续可调试、可验证、可在真实宿主里稳定运行。
- 不要把“宿主返回中文回答”单独当成插件完全正确的证据；必须继续联动 seam 日志、state DB、以及后续行为变化一起看。
- 本轮重点已经从“加载失败”转为“行为调试”，所以未来延续时不要再回到 tokenizer 依赖兼容层反复打地鼠，除非用户明确要求重新探索该技术方向。

## 本轮明确避免事项

- 不要再围绕 tokenizer 包做兼容性试验；用户已经明确要求“不要 tiktoken 了”，并接受 `chars / 4`。
- 不要把输出写成“先做 A 再做 B”的操作清单；用户现在要的是 continuation context，不是执行卡片。
- 不要重新回到“先证明插件能加载”这个旧 framing；这件事在 `ses_298ceb4bfffebFFJ0M7uLYD0bC` 里已经被真实宿主成功证明。
- 不要把本轮成功表述成“全部功能都已最终验收”；当前只证明真实宿主主链路可运行，尚未证明全部业务语义都完全正确。

## 缺失信息 / 待确认输入

- 还缺对最新成功会话 `ses_298ceb4bfffebFFJ0M7uLYD0bC` 的更细粒度 artifact 解读，例如 visible id 分配、mark replay、result group 状态、以及是否真的符合 `DESIGN.md` 的投影语义。
- 还缺多轮同一会话持续读取下 reminder / compaction / sidecar 演化的连续观测样本；当前只有“成功进入主链路”的单次强信号，还不足以证明后续压缩生命周期完整跑通。
- 还缺对 `chars / 4` 近似值在当前 payload 与阈值配置（如 `hsoft=30000`、`hhard=70000`）下的实际触发偏差评估；虽然用户当前不在乎精度，但行为调试时仍可能需要理解它对触发时机的影响。

## 风险与未决问题

- `chars / 4` 的主要风险已经从“运行时崩溃”转成“阈值估算偏差”：可能高估或低估 token，进而影响 reminder / compaction 的触发时机。
- 虽然已经有一次真实宿主成功样本，但还不能据此断言所有场景都稳定；更长会话、更多轮次、不同消息结构下仍可能暴露新的业务语义问题。
- 当前最新成功回答是对随机噪声 payload 的中文摘要，这更能证明链路可运行，而不是证明压缩策略本身优雅或语义充分；后续要避免把“能回答”误写成“压缩行为已完全正确”。
- 当前旧的 `.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` 仍保留了“宿主尚未成功加载”的旧阶段上下文；未来继续工作时应以本文件作为更新后的 continuation 起点，避免被旧失败叙事带偏。
