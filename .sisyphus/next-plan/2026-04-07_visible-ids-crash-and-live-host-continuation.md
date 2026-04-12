# 下一步上下文：visible-ids-crash-and-live-host-continuation

日期：2026-04-07

## 核心目标

插件已经在真实宿主中成功加载，seam 日志和 sidecar DB 均已形成。当前阻塞点是 `src/state/sidecar-store/visible-ids.ts:188` 的 `TypeError: null is not an object (evaluating 'row.canonical_id')`，需要修复这个崩溃，让插件在真实宿主中完整走通 `messages.transform` 投影路径，并最终进入"同一会话多轮读取 payload → 触发 reminder/压缩/sidecar 演化"的验证阶段。

## 用户用意猜测

- [高置信] 用户关心的是真实宿主链路能跑通，不是测试套件绿灯；每次修完代码都要用测试 agent 做一次真实宿主验证，而不是只跑本地测试。（依据：用户原话"不要整天跑test，你只负责实际测试"）
- [高置信] 代码改动由实现侧 AI 负责，现实宿主测试由测试 agent 负责，两者职责严格分离，不要混用。（依据：用户原话"代码改动交给你，现实测试交给测试agent，这样你能保持对代码的完全掌控"）
- [高置信] 任何时候都应先读完整版 `DESIGN.md` 再实现或测试，这是硬约束。（依据：用户原话"任何时候都应当先看design（完整版），你的测试员也一样"——但后来又说测试员不需要每次都读 DESIGN，只有实现侧需要）
- [中置信] 用户接受"修一次 → 真实宿主测一次"的节奏，不接受大量本地 test-only 循环；本地测试只作为安全网。（依据：handoff plan 约束）

## 已确认事实

- 插件加载链路已打通。真实宿主会话 `ses_2995e0fa6ffe6AUibmhUIlUe76` 中，host DEBUG 无 plugin error，`logs/seam-observation.jsonl` 存在，`state/ses_2995e0fa6ffe6AUibmhUIlUe76.db` 存在。（来源：测试 agent round 7 报告）
- `jsonc-parser` 依赖已完全移除，改为内联 `parseJsonc()` 实现（去注释 + 去 trailing comma + `JSON.parse`），零外部依赖。（来源：`src/config/runtime-config.ts` 当前状态）
- 当前崩溃点的完整 stack trace：
  ```
  TypeError: null is not an object (evaluating 'row.canonical_id')
    at mapVisibleIDAllocationRow (src/state/sidecar-store/visible-ids.ts:188)
    at src/state/sidecar-store/visible-ids.ts:77
    at runInTransaction (src/state/sidecar-store/helpers.ts:20)
    at allocateVisibleId (src/state/result-group-repository.ts:126)
    at allocateVisibleId (src/identity/canonical-identity.ts:56)
    at src/projection/projection-builder.ts:131
    at hydrateMessagePolicies (src/projection/projection-builder.ts:130)
    at build (src/projection/projection-builder.ts:65)
  ```
  （来源：测试 agent read-only 检查）
- `seam-observation.jsonl` 第一行是 `chat.params` seam 的 inputShape 观测，说明 `chat.params` hook 已经被宿主调用。（来源：`logs/seam-observation.jsonl`）
- 本地 typecheck 和相关测试（`prompt-resolution`、`shipped-runtime-regressions`、`plugin-hooks-contract`）全部通过。（来源：本轮 `npm run typecheck` + `node --import tsx --test ...` 输出）
- 真实宿主加载插件用的是 Bun，不是 Node.js。Bun 对没有 `exports` 字段的 npm 包（如 `jsonc-parser`、`json5`）的 ESM interop 行为与 Node.js 不同，所有 import 形式（named/namespace/default/createRequire/动态 import）均失败。这是已确认的宿主环境坑，不要再尝试任何 `jsonc-parser` import 变体。（来源：本轮多轮真实宿主测试 + 包结构分析）
- 测试 agent 当前 session ID 为 `ses_2996273cfffeRfPpaXnzKJG6cN`，下次复用。（来源：本轮 task 输出）
- 隔离宿主测试的正确命令：
  ```
  HOME=/root/_/opencode/opencode-context-compression/.tmp/opencode-home \
  OPENCODE_CONFIG=/root/_/opencode/opencode-context-compression/.tmp/opencode.context-compression.test.jsonc \
  /root/.opencode/bin/opencode run --print-logs --log-level DEBUG --model opencode/big-pickle "..."
  ```
  必须同时设置 `HOME` 和 `OPENCODE_CONFIG`，缺一不可。（来源：`.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` 第 19 行）

## 推断与判断

- [高置信] `mapVisibleIDAllocationRow` 收到了 `null` 行，说明 SQLite 查询返回了 null 而不是预期的行对象。根因很可能是 `visible_sequence_allocations` 表的 `INSERT OR IGNORE` 后紧跟 `SELECT` 时，在某些 Bun SQLite 实现下返回 null（Bun 的 SQLite API 与 Node.js `better-sqlite3` 行为不完全一致）。（依据：stack trace 指向 `visible-ids.ts:77` 的 `runInTransaction` 内部）
- [高置信] 这个崩溃发生在 `projection-builder.ts:65` 的 `build()` 调用链里，说明 `messages.transform` hook 已经被触发，只是在 visible ID 分配阶段崩溃。这是业务逻辑层的问题，不是加载层问题。（依据：stack trace）
- [中置信] Bun 的 SQLite `get()` 在没有匹配行时返回 `null` 而不是 `undefined`，而代码可能假设了 `undefined` 或直接解构。需要在 `mapVisibleIDAllocationRow` 调用前做 null 检查。（依据：Bun SQLite 文档行为 + 错误现象）
- [中置信] `tiktoken` 依赖可能也有类似的 Bun interop 问题（handoff plan 第 24 行提到过），但当前崩溃发生在 visible-ids，说明 tiktoken 暂时没有被触发到，或者已经被修过。需要确认。（依据：`.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` 第 24 行）

## 相关上下文入口

- `src/state/sidecar-store/visible-ids.ts` — 崩溃点，`mapVisibleIDAllocationRow` 函数在第 188 行，`allocateVisibleId` 的 SQLite 查询在第 77 行附近。
- `src/state/sidecar-store/helpers.ts:20` — `runInTransaction` 实现，理解 SQLite 事务边界。
- `src/identity/canonical-identity.ts:56` — `allocateVisibleId` 的调用入口，理解 visible ID 分配的上层语义。
- `src/projection/projection-builder.ts:65,130,131` — `build()` 和 `hydrateMessagePolicies()`，理解崩溃发生在投影流程的哪个阶段。
- `src/state/result-group-repository.ts:126` — `allocateVisibleId` 的另一层调用，理解 result group 与 visible ID 的关系。
- `DESIGN.md` — 权威设计契约，实现侧 AI 每次都必须先读完整版。
- `.sisyphus/next-plan/2026-04-07_live-host-plugin-load-loop.md` — 测试 agent 的操作手册，包含隔离命令、证据边界、固定模型等约束。
- `logs/seam-observation.jsonl` — 当前已有一行 `chat.params` 观测，可作为 seam 已激活的基线证据。
- `state/ses_2995e0fa6ffe6AUibmhUIlUe76.db` — 当前已创建的 sidecar DB，可用 `sqlite3` 检查表结构和数据。
- `.tmp/opencode.context-compression.test.jsonc` — 隔离测试用的宿主配置，只加载本插件，禁用内建 compaction。
- `.tmp/opencode-home/` — 隔离宿主 HOME，避免全局插件污染。

## 项目相关概要

- 这是一个 OpenCode server plugin，通过 `experimental.chat.messages.transform`、`chat.params`、`tool.execute.before` 三个 seam 实现上下文压缩。
- 宿主用 Bun 加载插件，插件入口是 `src/index.ts`，当前导出形态是 `default export { id, server }`（v1 契约），已与 upstream 对齐。
- sidecar DB 路径相对于插件根目录，不是宿主启动目录。`state/`、`locks/`、`logs/` 都在插件根目录下。
- visible ID 系统：每条 canonical message 分配一个永久递增的 `seq6_base62` 格式 ID，存在 `visible_sequence_allocations` 表，跨轮 replay 保持稳定。
- 投影流程：`messages.transform` → `projection-builder.build()` → `hydrateMessagePolicies()` → 对每条消息调用 `allocateVisibleId()` → SQLite 查询/插入。

## 约束与边界

- 代码改动只由实现侧 AI 负责，测试 agent 只做现实测试，不改代码。
- 测试 agent 复用 session `ses_2996273cfffeRfPpaXnzKJG6cN`，不要重新创建。
- 真实宿主测试固定模型 `opencode/big-pickle`，不要切换。
- 不要再尝试任何 `jsonc-parser` 或其他没有 `exports` 字段的 npm 包的 import 变体；Bun interop 问题已确认，内联实现是唯一可靠路径。
- `DESIGN.md` 是权威设计契约，实现侧 AI 每次都必须先读完整版再动代码。测试 agent 不需要每次都读。
- 不要把宿主能回答 `ok` 误写成插件加载成功；成功的标志是 repo-owned artifacts（`logs/seam-observation.jsonl`、`state/<session>.db`）出现。
- payload 使用 `live-runtime-proof/random-payload-5k-tokens.txt`（约 4603 tokens），通过同一会话重复读取逼近 `hsoft=30000`，不要用超大文件。

## 本轮明确避免事项

- 不要再在 `jsonc-parser` 的 import 形式上做任何试验；这条路已经彻底走死，内联实现已经解决问题。
- 不要让测试 agent 每次都读完整版 `DESIGN.md`；这是实现侧的约束，不是测试侧的。
- 不要把"宿主回答 ok"写成插件成功；这在多轮测试中已被反复证伪。
- 不要在插件尚未完整走通 `messages.transform` 之前就开始堆多轮 live 会话读取。
- 不要把测试 agent 的职责扩展到定位或修复；它只负责运行和报告。

## 缺失信息 / 待确认输入

- 还缺 `src/state/sidecar-store/visible-ids.ts` 第 77 行附近的完整代码，需要确认 SQLite 查询在 Bun 下返回 null 的具体条件。
- 还缺对 `tiktoken` 依赖在当前宿主环境下是否也有 Bun interop 问题的确认；handoff plan 提到过它曾经是第二层错误，但当前崩溃发生在 visible-ids，说明 tiktoken 可能还没被触发到。
- 还缺一次插件完整走通 `messages.transform` 后的正向 live 样本；在没有这个样本前，所有 artifact 结论仍然只能停留在"部分激活"。

## 风险与未决问题

- Bun 的 SQLite API（`Database.prepare().get()`）在没有匹配行时返回 `null`，而 Node.js `better-sqlite3` 返回 `undefined`。如果代码用 `!row` 做 null 检查，两者都能处理；但如果用 `row === undefined`，Bun 下会漏掉 null 情况。需要检查 `visible-ids.ts` 的防御性检查是否覆盖了 null。
- `tiktoken` 依赖的 Bun interop 状态未知。如果 visible-ids 崩溃修好后，下一层错误是 tiktoken，需要同样用内联实现或其他方式替代。
- 当前 `seam-observation.jsonl` 只有一行 `chat.params` 观测，`messages.transform` 的观测还没有出现，说明崩溃发生在 `messages.transform` 被完整执行之前。修好 visible-ids 崩溃后，需要确认 `messages.transform` 的 seam 日志也能出现。
