# 下一步上下文：jsonc-config-loading-research-handoff

日期：2026-04-07

## 核心目标

让 `opencode-context-compression` 插件在真实 OpenCode 宿主中稳定越过加载阶段，尤其是解决 `runtime-config` 读取过程中与 `jsonc-parser` 相关的真实宿主模块加载/互操作问题；在此基础上再恢复 repo-owned live artifact 链路观察。当前更具体的短期目标不是继续盲修 import 形状，而是**先基于参考实现和宿主源码，重新调研三份相关代码库对配置加载/JSONC 读取/插件入口契约的真实做法**，再决定本仓库的下一刀应落在哪里。

## 用户用意猜测

- [高置信] 用户当前最关心的是**尽快把真实宿主加载链路打通**，不接受在单一假设上持续打转。（依据：用户原话“思路走错了。仔细再想想”“别钻牛角尖”）
- [高置信] 用户希望把注意力转到**参考实现调研**而不是继续自造变体，因为他明确指定了三个代码库作为参照。（依据：用户原话“看看 /root/_/projects/oh-my-openagent /root/_/projects/opencode-dynamic-context-pruning 这两个插件是怎么写的，以及源码 /root/_/projects/opencode-upstream”）
- [高置信] 用户仍然接受“修一次 → 现实测试一次”的节奏，但当前这一轮已明确要求暂停实现，直接产出 next-plan，交给下一位 AI 继续调研与推进。（依据：用户原话“不要实现，不要自己造轮子！现在直接next plan”）
- [中置信] 用户仍然希望任务目标保持不变：最终还是要把链路跑通，只是为了减轻当前上下文负担，需要一次交接而不是改变目标。（依据：用户原话“只是为了减轻上下文负担，任务目标不变”）

## 已确认事实

- 当前仓库的插件入口已经对齐 upstream v1 server-plugin 契约：`src/index.ts` 现在是 `default export { id, server }`，并保留 named `server`。（来源：`src/index.ts`）
- 对应的本地测试调用面也已调整到 `pluginModule.server(...)`，而不是把 default 当成函数直接调用。（来源：`tests/e2e/interfaces/plugin-hooks-contract.test.ts`、`tests/e2e/runtime/shipped-runtime-regressions.test.ts`）
- 本地回归在多轮修改后一直能通过，至少包括：
  - `tests/e2e/interfaces/plugin-hooks-contract.test.ts`
  - `tests/e2e/interfaces/prompt-resolution.test.ts`
  - `tests/e2e/runtime/shipped-runtime-regressions.test.ts`
  （来源：本会话中多次 `node --import tsx --test ...` 输出）
- 真实宿主下插件始终还没稳定加载成功；宿主会话会继续创建并回答 `ok`，但这不代表插件生效。（来源：多轮 tester-only live run 回报）
- 最新一轮真实宿主隔离测试中，测试员已在每轮开始前清空 `logs/*.jsonl` 和 `logs/debug-snapshots/*`，因此现场具备较好的“单轮一证据”判读条件。（来源：tester child agent 最近两轮报告）
- 最新一轮真实宿主会话 ID 为 `ses_299b7dfd5ffeAv4O4kAIJLVmH1`，错误文本为：
  `opencode-context-compression runtime config error: jsonc-parser module did not expose a callable parse() function. observed=0:{type=object,keys=[],parse=missing,default=false}`
  （来源：tester child agent 最新 live report）
- 上述 `observed=...` 文本来自当前 `src/config/runtime-config.ts` 中新增的模块形状观测逻辑，说明在真实宿主里 `await import("jsonc-parser")` 返回的是**空对象**，至少在当前导入路径上看不到 `parse` 或 `default`。（来源：`src/config/runtime-config.ts` + 最新 live report）
- 在真实宿主多轮测试里，repo-owned artifact 一直没有形成 session 级证据：
  - `state/<session>.db` 不存在
  - `locks/` 通常不存在
  - `logs/runtime-events.jsonl` 不存在
  - `logs/seam-observation.jsonl` 在清空后往往也不会为 live session 重建
  - `logs/debug-snapshots/` 无对应文件
  （来源：tester child agent 多轮 live report）
- 当前 `src/config/runtime-config.ts` 已被改成 async `loadRuntimeConfig()`，通过运行时 `await import("jsonc-parser")` 获取模块，并递归沿 `default` 链查找 `parse`。（来源：`src/config/runtime-config.ts`）
- `src/index.ts` 已相应改为 `const runtimeConfig = await loadRuntimeConfig();`，`src/runtime/runtime-config-loader.ts` 与 `tests/e2e/interfaces/prompt-resolution.test.ts` 也已跟进 async 调用。（来源：`src/index.ts`、`src/runtime/runtime-config-loader.ts`、`tests/e2e/interfaces/prompt-resolution.test.ts`）
- `oh-my-openagent` 的 JSONC 解析工具 `src/shared/jsonc-parser.ts` 直接使用包级 `import { parse, ParseError, printParseErrorCode } from "jsonc-parser"`，没有尝试私有 `lib/umd` / `lib/esm` 路径。（来源：`/root/_/projects/oh-my-openagent/src/shared/jsonc-parser.ts`）
- `opencode-dynamic-context-pruning` 的插件入口仍然是 `default export plugin` 的函数形态，且配置在插件入口里同步读取 `getConfig(ctx)`。（来源：`/root/_/projects/opencode-dynamic-context-pruning/index.ts`）
- upstream 宿主的插件 loader 通过 `await import(entry)` 加载插件模块，优先读取 `default export { server() }` 的 v1 插件形态，不命中才走 legacy fallback。（来源：`/root/_/projects/opencode-upstream/packages/opencode/src/plugin/index.ts`、`/root/_/projects/opencode-upstream/packages/opencode/src/plugin/shared.ts`）
- 用户明确要求：等链路真正跑起来后，要用 next-plan 做一次交接；甚至测试员子 agent 也可以产出 next-plan 草稿，但当前这次交接的目的主要是减轻上下文负担，任务目标不变。（来源：用户原话）

## 推断与判断

- [高置信] 当前主问题已经不该继续被表述为“再换一种 `jsonc-parser` import 写法试试”，因为真实宿主已经暴露出与本地 Node/Bun 完全不同的模块表象：`await import("jsonc-parser")` 在宿主现场里甚至可能是空对象。（依据：最新 live report 的 `observed=0:{type=object,keys=[],parse=missing,default=false}`）
- [高置信] 下一位 AI 最有价值的工作不是继续在本仓库内部做更多 import 变体试错，而是先重新梳理三份参考代码里**配置加载真正是在哪个阶段发生、依赖如何被宿主解释、以及是否存在绕开 `jsonc-parser` 互操作层的方法**。（依据：用户指定三份参考代码库 + 当前已出现多轮互操作试错）
- [中置信] `oh-my-openagent` 对 `jsonc-parser` 的包级 named import 能工作，更可能是因为它运行在自己的既定宿主/构建链里，而不是因为这种写法对当前 OpenCode 外部插件宿主天然稳健。（依据：`oh-my-openagent` 自己的工程环境与本仓库真实宿主场景不同）
- [中置信] `opencode-dynamic-context-pruning` 的配置读取方式可能比 `jsonc-parser` 本身更值得调研，即：它是否完全依赖普通 JSON/JSONC 文件、是否通过不同的 loader 边界读入、是否把配置读取延后到更安全的阶段。（依据：当前主要失败点发生在插件初始化早期）
- [中置信] 继续保留当前“每次真实宿主测试前先清理 logs/snapshots”的做法是对的，因为它已经大幅降低了旧日志干扰；这条做法应继续沿用到后续会话。（依据：最近几轮 tester-only live run 的现场更干净，结论更明确）

## 相关上下文入口

- `src/config/runtime-config.ts` — 当前所有 `jsonc-parser`/JSONC 读取实验都集中在这里；最新版本带有 `observed=...` 模块形状诊断。
- `src/index.ts` — 插件入口，已改为 `await loadRuntimeConfig()`。
- `src/runtime/runtime-config-loader.ts` — 运行时 config loader，已随 `loadRuntimeConfig()` 异步化。
- `tests/e2e/interfaces/prompt-resolution.test.ts` — 直接覆盖 runtime config 加载契约，是变更这条链路后最敏感的回归面之一。
- `tests/e2e/interfaces/plugin-hooks-contract.test.ts` — 入口契约测试，确认当前 default/server 形态与 upstream 对齐。
- `tests/e2e/runtime/shipped-runtime-regressions.test.ts` — 真实运行面较近的本地回归测试。
- `/root/_/projects/oh-my-openagent/src/shared/jsonc-parser.ts` — `oh-my-openagent` 的 JSONC 解析入口；可比较它为何能直接用包级 named import。
- `/root/_/projects/oh-my-openagent/src/plugin-config.ts` — `oh-my-openagent` 的配置读取主流程。
- `/root/_/projects/opencode-dynamic-context-pruning/index.ts` — 参考插件入口；可继续向 `lib/config` 深挖其配置读取时机与边界。
- `/root/_/projects/opencode-upstream/packages/opencode/src/plugin/index.ts` — 宿主插件 loader 主逻辑。
- `/root/_/projects/opencode-upstream/packages/opencode/src/plugin/shared.ts` — 宿主对 v1/default export 插件的结构性要求。
- `.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` — 测试员模式、真实宿主隔离方式、固定模型与证据边界的历史上下文。
- `DESIGN.md` — 当前设计真相源；尤其是 sidecar/log/lock/snapshot 期望值都在这里。

## 项目相关概要

- 本仓库是一个 OpenCode server plugin，最终目标是通过 `experimental.chat.messages.transform`、`chat.params`、`tool.execute.before` 等 seam 实现上下文压缩。
- 当前真正卡住的不是 projection/compaction 逻辑，而是**插件初始化阶段的 config 读取**；只要 `loadRuntimeConfig()` 还在真实宿主里失败，后面的 seam、sidecar、DB、locks、runtime log、snapshots 都不会进入可验证状态。
- upstream 宿主本身通过 `await import(entry)` 加载插件，所以插件内部的同步/异步边界是可以调整的；本轮已经验证了把 config load 变成 async 不会破坏本地测试面。
- 当前任务的真正难点是：**真实宿主对外部插件依赖模块的解释方式，与本地 Node/Bun 的直接运行结果不一致**。这说明下一步更像“宿主外部插件模块解析/配置加载模式调研”问题，而不只是单文件 bugfix。

## 约束与边界

- 任务目标不变：最终还是让链路跑起来；这次 next-plan 只是为了减轻上下文负担，不是换题。（来源：用户原话）
- 当前明确停止继续“自己造轮子式”的立即实现，下一位 AI 先把三份参考代码库研究透，再决定本仓库下一刀怎么下。（来源：用户原话“不要实现，不要自己造轮子！现在直接next plan”）
- 不要再把时间花在无穷无尽的 import 语法试错上，除非新的调研结果证明某种宿主约束必须这样做。
- 继续保持“修一次 → 真实宿主测一次”的主节奏，不要回到大量本地 test-only 循环；本地测试只作为安全网。
- 保持测试员子 agent 的角色边界：只做现实测试、不改代码；每次开始前先清空 `logs/*.jsonl` 和 `logs/debug-snapshots/*`。

## 本轮明确避免事项

- 不要继续在单一 `jsonc-parser` import 假设上钻牛角尖。（来源：用户原话“思路走错了。仔细再想想”“别钻牛角尖”）
- 不要直接自己造一个本地 JSONC 解析轮子来绕开问题；用户已明确叫停这条路。（来源：用户原话“不要实现，不要自己造轮子！”）
- 不要在每轮现实测试之间让测试员连续空跑多轮同类验证；正确节奏仍是“修代码之后再测”。（来源：用户对流程的纠正）
- 不要把宿主会回答 `ok` 写成插件成功；这一点在多轮 live run 中已被反复证伪。（来源：tester child agent 多轮报告）

## 缺失信息 / 待确认输入

- 还缺一份更深入的跨仓调研结论：`oh-my-openagent`、`opencode-dynamic-context-pruning`、`opencode-upstream` 在配置加载和 JSONC 读取上，哪些做法是可直接迁移到当前插件宿主场景的，哪些只是它们各自工程环境里的局部成立。
- 还缺对 `opencode-dynamic-context-pruning/lib/config` 等更深层配置加载实现的直接阅读结果；本轮只读到了入口与少量 grep 线索。
- 还缺“为什么真实宿主里 `await import("jsonc-parser")` 结果会是空对象”的宿主层解释；当前只有现象，没有根因说明。
- 还缺一次真正 plugin load 成功后的正向 live 样本；在没有这个样本前，所有 artifact 结论仍然只能停留在“未形成”。

## 风险与未决问题

- 如果下一位 AI 继续只在本仓库里试 import 形状，而不真正研究三份参考代码库，很可能会重复本轮已经踩过的试错路径。
- 当前 `runtime-config.ts` 已经经历多轮 sync/async/import-path 变形；如果后续继续改它，必须警惕把本地测试链和真实宿主链再拉开。
- 由于真实宿主每轮只给一层错误文本，调研结论若不够扎实，后续仍可能继续陷入“修一层、露一层”的漫长链路。
- 当前 tester child agent 的 session 已持续复用在 `ses_299d4e005ffejAVURbm3VNhSIq` 这一条子会话上下文里；如果后续还要继续使用它产出 live 结果或 next-plan，需要明确它只是测试员，不负责实现或诊断。
