# 下一步上下文：real-host-dispatch-block-and-visible-id-sql-cutover

日期：2026-04-08

## 核心目标

在不偏离 `DESIGN.md` 的前提下，继续把 `opencode-context-compression` 的真实宿主验证推进到真正可证明的边界，并保持 sidecar / visible-id 实现与设计契约一致。当前最重要的两条主线分别是：一条是**真实宿主里 `compression_mark` 仍未形成实际 dispatch artifact**；另一条是**visible-id 的 SQL 持久化已经按设计收回到 `canonical_id -> (seq6, base62)`，不再把完整 visible id 文本当成持久真相**。

## 用户用意猜测

- [高置信] 用户真正关心的是“设计契约不能继续漂移”，尤其不能再拿当前实现或临时 artifact 去反向覆盖 `DESIGN.md`。（依据：用户明确质疑我把 8 位 suffix / 当前 SQL 落地当成设计本身，并指出“sql 设计我怎么记得是一个id一个checksum，临时拼？”）
- [高置信] 用户不接受 AI 自写自测式验证；真实功能结论必须来自 real-host artifacts，而不是测试代码或模型自述。（依据：用户明确说“不要让我看到你使用test”“ai写test代码是无效的，因为是自己测自己”）
- [高置信] 用户希望把“真实宿主 dispatch 问题”和“SQL / design 对齐问题”分开，不允许把后者修完就伪装成前者也被证明了。（依据：本轮用户连续把焦点压回 design 契约、消息记录、真实 tool call 是否真正发生）

## 已确认事实

- 真实宿主激活路径已确认必须使用 `XDG_CONFIG_HOME=<sandbox-root>`，不能依赖 `OPENCODE_CONFIG_PATH`；`opencode debug config` 能真实证明 `plugin` 与 `plugin_origins` 是否指向沙箱配置。（来源：本轮 real-host runs；`docs/agent-live-test-guide-with-mitmproxy.zh.md`；旧 next-plan）
- build-first 入口已被确认，真实宿主应走 `dist/index.js` 而不是源码直载。（来源：`.tmp/opencode.context-compression.test.jsonc`；旧 next-plan；本轮 build/host 验证）
- 曾经存在一个真实 `bash` 工具成功进入 seam 的宿主样本：`ses_297aaa52fffePzbW8RF2ZlPT9s`，其中 `logs/runtime-events.jsonl:5` 记录了 `tool.execute.before` 且 `payload.tool:"bash"`。（来源：本轮长期 real-host agent 报告）
- 多个后续 fresh real-host session 中，即使 prompt 明确要求调用工具，canonical host history 仍常表现为 assistant `parts: []`，没有 tool part / callID / tool result / `tool.execute.before`。（来源：`ses_2978b5becffenqpOuC753Ubd9R`、`ses_2977910eaffeRpvFT3KklUpF5f`、`ses_29774b554ffeJbUw0lk3wgWgKB`、`ses_29767f1beffeSRVu7Q4q8eTG7r` 的 export / runtime-events / seam-observation）
- 专门做过一个**两轮 fresh session 实验**来切断猜测，session id 为 `ses_29767f1beffeSRVu7Q4q8eTG7r`：
  - turn 1 只要求模型用自然语言回答“看到了哪些 visible ids、能不能看到 `compression_mark`”，但 canonical host reply 仍为空 `parts: []`；没有自然语言答案落到 host history。（来源：`opencode export "ses_29767f1beffeSRVu7Q4q8eTG7r"`）
  - turn 2 用该 session 自己真实投影出来的 visible id `compressible_000002_6Awmo1AN` 明确要求只调用一次 `compression_mark`，但仍没有 tool part、没有 `tool.execute.before`、没有 `compressionMarkToolCalls`、没有 result_groups。（来源：`logs/debug-snapshots/ses_29767f1beffeSRVu7Q4q8eTG7r.{in,out}.json`、`logs/runtime-events.jsonl:28-30`、`logs/seam-observation.jsonl:21-22`、`state/ses_29767f1beffeSRVu7Q4q8eTG7r.db`）
- 当前关于 `compression_mark` 的最准确 real-host 结论是：**尚无任何 repo-owned artifact 证明它被真实 dispatch 到 host tool seam**；现有证据更像“tool call 根本没形成/没提交”，而不是“已 dispatch 但插件没接住”。（来源：长期 real-host agent 全部样本汇总）
- 用户明确纠正了我对 visible-id suffix 和 SQL 设计的错误 framing：不能拿当前 artifact 形状覆盖 design。`DESIGN.md` 的现行设计要点是：sidecar 至少持久化 `canonical_id`、`seq6`、`base62`，最终 `<visible-type>_<seq6>_<base62>` 在 projection/render exit 拼出。（来源：`DESIGN.md:523-549`, `956-959`, `1176-1178`；用户原话）
- 本轮已经完成一次 **SQL / visible-id 持久化 cutover**，把 sidecar 收回到 design 契约：
  - `visible_sequence_allocations` 现在只保留 `canonical_id`, `visible_seq`, `visible_base62`, `allocated_at`。（来源：`src/state/sidecar-store/schema.ts`）
  - 已去掉持久化列 `visible_kind` 与 `assigned_visible_id`。（来源：`src/state/sidecar-store/schema.ts`, `src/state/sidecar-store/visible-ids.ts`）
  - `assignedVisibleId` 现在改为运行时由 `visibleKind + visibleSeq + visibleBase62` 计算出来，而不是数据库真相。（来源：`src/state/result-group-repository.ts`）
  - scheduler 的 fallback visible-id 路径也改成运行时格式化，不再把 `assignedVisibleId = canonicalId` 当成伪真相持有。（来源：`src/runtime/chat-params-scheduler.ts`）
- 本轮按用户要求删除了相关测试，没有新增任何测试。已删除：
  - `tests/e2e/database/schema-bootstrap.test.ts`
  - `tests/e2e/database/replay-rebuild.test.ts`
  - `tests/e2e/database/result-group-idempotency.test.ts`
  （来源：本轮代码改动）
- 教程里的测试模型文案已改成 `qwen 3.6 free`，并重新 grep 确认仓库内不再残留 `big pickle` / `big-pickle` / `opencode/big-pickle`。（来源：`docs/agent-live-test-guide-with-mitmproxy.zh.md`；本轮 grep 结果）
- 本轮非测试型验证已完成且通过：`lsp_diagnostics` for `src/` 为 0 error，`npm run build` 成功。（来源：本轮 tool outputs）

## 推断与判断

- [高置信] 当前最关键的业务阻塞不是 sidecar / replay / result_groups，而是**真实 host/model 流里 assistant 回复本身经常为空，tool call 没有形成**；因此继续深挖 mark replay、scheduler、result-group 成功路径都容易再次越层。（依据：多轮 real-host session export 共同表现为 assistant `parts: []`）
- [高置信] SQL / visible-id 这条线已经从“明显偏离 design”收回到了“至少持久化形状符合设计边界”；后续若继续讨论 visible-id，不应再把 `visible_kind` 或完整 prefixed id 当成持久层真相。（依据：本轮已修改 schema 和仓储映射）
- [中置信] `DESIGN.md` 里 `q7/m2/k9` 这类 suffix 示例更像早期示例文本，不应再被当作严格长度契约；真正应遵守的是“稳定 base62/checksum 风格短后缀 + single-exit render”的结构性描述。（依据：`DESIGN.md` 同时存在示例与更明确结构描述；用户已纠正“不要脱离 design”）
- [中置信] 当前 host/model dispatch 异常不一定是 `compression_mark` 独有问题，因为新的 fresh `bash` 对照 session 也可能完全没有 tool call 形成；但 `compression_mark` 仍然没有任何正向派发样本，因此暂时不能缩窄成插件工具特异性 bug。（依据：`ses_2977910eaffeRpvFT3KklUpF5f`、`ses_29774b554ffeJbUw0lk3wgWgKB`）

## 相关上下文入口

- `DESIGN.md` — visible-id、sidecar、single-exit render、mark/replay/scheduler/reminder/lock 的权威契约。
- `.sisyphus/notepads/tutorials/2026-04-07_design-first-single-session-live-debug.md` — 真实宿主调试纪律、artifact truth、`XDG_CONFIG_HOME` 激活基线。
- `.sisyphus/next-plan/2026-04-07_real-host-full-functionality-debug-continuation.md` — 上一轮 real-host frontier，总结了 activation 已通但 `compression_mark` 未进 seam 的关键边界。
- `.sisyphus/next-plan/2026-04-08_real-host-dispatch-block-and-visible-id-sql-cutover.md` — 本续接包本身。
- `docs/agent-live-test-guide-with-mitmproxy.zh.md` — 当前 live-guide，模型文案已改为 `qwen 3.6 free`。
- `src/state/sidecar-store/schema.ts` — 当前 `visible_sequence_allocations` 已收敛后的 schema。
- `src/state/sidecar-store/visible-ids.ts` — 当前 sidecar visible-id 持久化读写逻辑。
- `src/state/result-group-repository.ts` — 当前在运行时拼 `assignedVisibleId` 的入口。
- `src/runtime/chat-params-scheduler.ts` — 当前 scheduler 的 visible-id fallback / eligibility path。
- `logs/runtime-events.jsonl`、`logs/seam-observation.jsonl`、`logs/debug-snapshots/`、`state/<session>.db` — 真实宿主 artifact 真相面。
- `ses_29767f1beffeSRVu7Q4q8eTG7r` — 最重要的两轮 host 实验样本；适合快速恢复“模型没回答、也没 dispatch mark tool”的事实边界。

## 项目相关概要

- 这个插件的权威真相模型仍然是：host canonical history 是唯一真相源，mark 真相来自历史 replay，SQLite sidecar 只承载派生结果与稳定映射，不是第二套 transcript。（来源：`DESIGN.md`）
- visible-id 这条链上，当前应把持久层与渲染层严格分开：sidecar 负责 `canonical_id -> (seq6, base62)`，projection/render 负责把当前 `visibleKind` 与 `(seq6, base62)` 拼成最终 prompt-visible id。（来源：`DESIGN.md:523-549`, `1176-1178`；本轮代码改动）
- 当前真实宿主验证不能用自动化测试替代，因为用户明确要求只认 real-host artifacts；测试代码即使存在，也不能被表述成业务证明。（来源：用户原话）

## 约束与边界

- 不要再把“当前 artifact 长什么样”当作 design 本身；设计解释必须回到 `DESIGN.md`，尤其是 visible-id / sidecar 边界。
- 不要写或补任何测试来证明这次工作；用户已经明确否定 AI 自写自测式验证。
- 不要把 SQL / visible-id cutover 误写成 `compression_mark` dispatch 问题已修复；这是两条不同主线。
- 不要再把 `msg_*` 当成 `compression_mark` 目标 id；真实宿主 prompt 若要调用 mark tool，必须使用当前 projection 输出的 visible ids。
- 不要在 dispatch 还未被证明之前，就对 replay / scheduler / result_groups / reminder / lock 下失败结论。

## 本轮明确避免事项

- 不要再说“design 允许 8 位 suffix，所以当前 artifact 没问题”这类倒置表述。用户已经明确纠正：不能脱离 design，更不能拿现状覆盖设计。
- 不要再把 SQL 设计说成“本来就该持久化完整 visible id”；用户明确记得、且 `DESIGN.md` 也支持“一个 canonical id，一个 seq/base62，运行时拼”。
- 不要再用测试代码证明自己改对了；本轮已经按要求删除相关测试，而不是重写它们。
- 不要把模型是否“看得到 tool”与“是否真的 dispatch 了 tool”混为一谈；目前最多只能说某些配置面可见，但消息记录与 runtime artifacts 仍未证明 dispatch。

## 缺失信息 / 待确认输入

- 还缺一次**真正形成 tool call** 的 fresh real-host 样本，最好同时满足：canonical export 出现 tool part / callID，或 `tool.execute.before` 出现 `compression_mark`，或 `compressionMarkToolCalls.total > 0`。
- 还缺用户是否要继续把 `.sisyphus/next-plan/` 中几份旧 handoff 里的模型名也统一改掉；本轮已经清空仓库 grep 命中的旧模型名，但如果后续新增/恢复旧计划文件，需要保持同一口径。
- 还缺对 remaining visible-id behavioral tests 的用户态度边界：本轮删除的是最直接锁死旧 SQL 形状的数据库测试；若用户希望“凡与 visible-id 相关的 test 都删”，还需继续收缩测试面。

## 风险与未决问题

- 当前 real-host 最大风险仍然是：如果下一位继续把“assistant 没回答 / 没有 tool part”写成“插件内部 mark replay 失败”，会再次在错误层级上浪费上下文。
- 当前 SQL cutover 之后，虽然 build 与 diagnostics 已通过，但尚未经过用户允许的真实 host 回归观察，因此不能把“持久化设计已对齐”写成“整体 visible-id 行为已在真实宿主完全证明”。
- scheduler fallback 当前通过运行时格式化 visible id 避开了持久化漂移，但它是否仍是最理想的 design 形状，仍可能需要后续更细致收束；不过这已经不是本轮最高优先级。
- 若后续有人重新引入 `visible_kind` / `assigned_visible_id` 持久化或根据 artifact 反写 design，visible-id 这条线会再次漂移，必须警惕。
