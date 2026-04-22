# 下一步上下文：plugin-startup-and-replay-regression

日期：2026-04-22T05:40:00+00:00

## 核心目标

确认插件在真实宿主里是否稳定启动并真正参与运行时链路；如果已启动，则定位为什么 `compression_mark` 调用没有进入 replay / scheduler / unresolved mark 统计，同时修复 msg id 在发给模型与最终显示链路中的异常表现，保持普通 `compact` 语义可用且不引入 delete 路径。

## 用户用意猜测

- [高置信] 用户真正关心的是“插件在真实宿主里有没有生效”，不是局部代码是否看起来合理，因为用户多次追问启动、toast、压缩触发、mark 是否进入 replay。（依据：用户连续追问“插件根本没启动”“为什么还没触发压缩”“重新mark”“查”）
- [高置信] 用户希望优先修真实运行链路上的可观察问题，而不是继续扩展设计讨论，因为用户多次打断长解释，要求直接看 log、给当前值、直接修正契约与行为。（依据：用户明确指出“信息熵太低”“检查一下log”“重新mark”“先修tool参数不显示”）
- [中置信] 用户对 delete 路径当前没有兴趣，明确要 normal compaction only；后续任何自动删除或 delete framing 都会被认为偏题。（依据：多次 hard reminder 要求“normal compaction”“not deletable”）

## 已确认事实

- 插件在主日志中至少有多次成功加载记录，且 startup toast 请求曾成功完成；例如 `2026-04-22T04:14:26/27` 的主日志显示插件加载后 `/tui/show-toast` 完整走到 `status=completed`。（来源：`/root/.local/share/opencode/log/2026-04-22T041426.log`）
- 曾经有一次启动被空的 `prompts/projection-leading-user.md` 阻塞；后来已改成该文件允许为空且空时不插入 leading user 消息，不再因此阻塞启动。（来源：`src/config/runtime-config.ts`、早前主日志 `2026-04-22T031000.log`）
- startup toast 的调试日志一度被我改成同步等待，导致插件启动卡住；随后已改回非阻塞。当前 startup toast 的附加 runtime 日志已存在于 `logs/runtime-events.jsonl`。（来源：`src/index.ts`、`logs/runtime-events.jsonl` 中 `plugin-startup` 记录）
- 当前 session `ses_24cd50094ffeeWhjPnuwP9IOu1` 的 runtime log 一直显示：`totalCompressibleTokenCount` 很高，但 `uncompressedMarkedTokenCount=0`、`pendingMarkCount=0`、`schedulerState="idle"`，理由是 `no unresolved replayed marks are currently queued for compaction`。（来源：`logs/runtime-events.jsonl`，尤其 `11016` 之后多条 `experimental.chat.messages.transform` / `chat.params` 记录）
- 当前 session 同时显示 `compressionMarkToolCalls.total=0`、`replayedMarkIntents.total=0`、`activeMarkTree.totalNodeCount=0`，说明运行时没有把当前会话里的 `compression_mark` 调用 replay 成有效 mark intent。（来源：`logs/runtime-events.jsonl` 同一批 `projectionDebug` 记录）
- 主日志里能看到大量 `tool.registry status=started/completed compression_mark`，说明宿主确实执行了该工具，但 runtime replay 侧没有吃到结果。（来源：`/root/.local/share/opencode/log/2026-04-22T044951.log`）
- 运行时代码主链已经开始收缩 `compression_mark` 输入契约：从嵌套 `target.startVisibleMessageID/endVisibleMessageID` 转向顶层 `from` / `to`，并且去掉固定 `contractVersion` / `v1` 参数；核心运行时代码与 docs 的主链已改，tests 仍有残留待清理。（来源：`src/tools/compression-mark/contract.ts`、`src/tools/compression-mark/tool.ts`、`src/history/history-replay-reader.ts`、`src/runtime/session-history.ts`、`.sisyphus/docs/compaction/mark-tool-contract.md`、`.sisyphus/docs/operator/compression-mark-usage.md`）
- 流式 compaction transport 已经开始实现：配置层新增了 `compressing.firstTokenTimeoutSeconds` 和 `compressing.streamIdleTimeoutSeconds`，`direct-llm.ts` 改成了三家 provider 的流式读取路径，但这部分尚未经过真实运行验证。（来源：`src/config/runtime-config.ts`、`src/config/runtime-config.jsonc`、`src/compaction/transport/direct-llm.ts`）
- 当前 msg id 设计不是“每个请求只加一个前缀”，而是每条 canonical / result-group 可见消息各自 prepend visible id；最终 assistant 输出在 `experimental.text.complete` 里会 strip leading visible id。bug 仍在于实际可见行为和这条设计不一致。（来源：`src/projection/rendering.ts`、`src/runtime/messages-transform.ts`、`src/runtime/text-complete.ts`）

## 推断与判断

- [高置信] 当前更像是“插件启动了，但 replay / history ingestion 断了”，而不是“插件根本没启动”。（依据：主日志插件加载成功 + startup toast 成功；但 runtime log 中 mark/replay 指标始终为 0）
- [高置信] `compression_mark` 真正的问题在于“tool 执行结果没有进入当前 session 的 replayable history”，而不是 scheduler threshold 本身，因为即使 `totalCompressibleTokenCount` 很高，`uncompressedMarkedTokenCount` 仍然是 0。（依据：`logs/runtime-events.jsonl` 中当前 session 的 `projectionDebug` 与 `chat.params` 记录）
- [中置信] 当前会话中的宿主工具注册仍是旧版本 schema，因此即使仓库代码改成 `from/to`，当前会话真正可调用的 `compression_mark` 仍可能是旧签名；这会让“按新接口实际调用”与“按新接口继续改代码”出现短暂脱节。（依据：本轮多次讨论“当前会话工具接口未切换”，以及宿主工具注册行为通常在会话启动时固化）
- [高置信] 工具参数摘要显示问题不在插件 projection 侧，而在宿主 tool-call 卡片摘要策略：宿主似乎只显示顶层简单字段，不展开嵌套对象。因此把 `target.*` 改成顶层 `from/to` 是比继续深挖摘要渲染器更短的修法。（依据：`compression_mark` 卡片只显示 `contractVersion` / `mode`；`lsp_diagnostics` 卡片显示顶层 `filePath` / `severity`；插件仓库中未发现字段级摘要控制器）
- [中置信] msg id bug 更可能出在宿主如何消费 transform 后 envelope 的 text parts，而不是 projection 没 prepend visible id，因为 canonical 消息在 `projection/rendering.ts` 已明确 prepend，`messages-transform.ts` 也试图把 `message.contentText` 落到第一个 text part。（依据：`src/projection/rendering.ts`、`src/runtime/messages-transform.ts`、`src/runtime/text-complete.ts`）

## 相关上下文入口

- `logs/runtime-events.jsonl` — 当前 session 的真实运行证据，尤其 `ses_24cd50094ffeeWhjPnuwP9IOu1` 下的 `projectionDebug`、`chat.params`、`plugin-startup` 记录。
- `/root/.local/share/opencode/log/2026-04-22T044951.log` — 宿主主日志，能看到插件加载、startup toast、`compression_mark` 工具执行次数等。
- `src/tools/compression-mark/contract.ts` — `compression_mark` 输入契约、校验和错误消息的核心文件；当前正在收缩为 `mode` / `from` / `to` / `hint?`。
- `src/tools/compression-mark/tool.ts` — 宿主可见 tool schema 和文案；当前已部分去掉 `contractVersion` / `target`，但需要和 tests/文档一起收尾。
- `src/runtime/session-history.ts` — 宿主历史里的 `compression_mark` tool result 如何被解析成 replay sources；当前问题很可能就在这一层没有吃到真实成功结果。
- `src/history/history-replay-reader.ts` — replayable tool entries 如何变成 mark intents / tool call stats。
- `src/projection/rendering.ts` — canonical/result-group 消息如何 prepend visible id。
- `src/runtime/messages-transform.ts` — projection 如何变成 host envelopes，尤其 text part 落点逻辑。
- `src/runtime/text-complete.ts` — assistant 最终文本如何 strip leading visible id。
- `src/compaction/transport/direct-llm.ts` — 三家流式 transport 的新实现位置，尚需真实验证。
- `.sisyphus/docs/compaction/mark-tool-contract.md` 与 `.sisyphus/docs/operator/compression-mark-usage.md` — 已开始同步新契约，但还需确认最终文案与实际宿主工具注册一致。

## 项目相关概要

- 这个插件的主链是：宿主历史 → replay history sources → mark tree / projection → `messages.transform` 输出给宿主 → `chat.params` 根据 unresolved marked tokens 决定是否调度后台 compaction。
- scheduler 触发压缩看的不是全局 `totalCompressibleTokenCount`，而是 `uncompressedMarkedTokenCount`，也就是“已经进入 replayable mark tree 且尚未压缩”的 token 总数。
- `compression_mark` 只是写 replayable tool result，不直接调度压缩；scheduler 后续再根据 replay 出来的 unresolved marks 和 threshold 决定是否 dispatch。
- 当前 msg id 语义是“每条可见消息级前缀”，不是“每请求单一前缀”；最终 assistant 输出再在 `text-complete` 中 strip 掉自身前缀。
- 当前仓库正在做两条重要收敛：一条是 `compression_mark` 契约扁平化（去掉 `contractVersion` 与 `target`），另一条是 direct LLM transport 流式化并引入首字 / 空闲 / 总超时三超时模型。

## 约束与边界

- 用户明确要求只走 **normal compaction**，不要把任何当前上下文按 deletable 处理。（来源：多次 hard reminder）
- 用户不接受低信息熵长解释，后续输出必须先给当前值、当前状态、当前结论，再给最小必要推断。（来源：用户多次指出“信息熵太低”）
- 不要把“插件没触发压缩”简单归因到 threshold；当前更重要的是先解释为什么 unresolved 一直是 0。（来源：当前 session log）
- 不要再把固定不变的 `contractVersion: v1` 当成合理公开参数；用户已经明确要求删除这类无意义参数。（来源：用户原话“一个固定不变的参数意义何在？”）
- 在未确认宿主新 schema 已重载前，不要把“仓库代码已经改成 `from/to`”误说成“当前会话工具已经可按 `from/to` 调用”。

## 本轮明确避免事项

- 不要继续无根据地多次 mark 同一段上下文，尤其在 replay ingestion 明显异常时。（用户多次要求先查、先修基础问题）
- 不要把“total compressible token 很高”重新表述成“应该已经触发压缩”；用户已经反复追问当前 unresolved 到底是多少。
- 不要再把工具参数显示问题归因到本插件 projection；当前更短的解释是宿主摘要策略偏好顶层字段。
- 不要再写“contractVersion=v1 必须怎样”，该字段已经被用户判定为应删除的噪音参数。

## 缺失信息 / 待确认输入

- 仍缺一条直接证据证明：当前 session 的宿主历史里，最近一次 `compression_mark` tool result 到底长什么样、有没有被 `session-history.ts` 读到；当前只看到了 tool registry 执行记录和 replay 指标为 0，还没看到那条具体 host history payload。（影响：这是判断 replay 断点是在宿主写入前、写入后还是解析时的关键）
- 仍缺宿主重新加载插件后的新 tool schema 可见性确认；当前代码在收缩到 `from/to`，但当前会话可能仍使用旧注册版本。（影响：不确认这一点就无法安全判断“新工具标记失败”到底是代码还是会话缓存）
- 仍缺对流式 transport 的真实运行验证，包括三家 provider 的 SSE 解析是否与现网兼容。（影响：这部分虽然已进代码，但还不是已确认事实）

## 风险与未决问题

- `compression_mark` replay 仍可能完全失效，即使工具执行成功；如果宿主历史根本没记录成功结果，scheduler 永远不会看到 unresolved marks，压缩也不会触发。
- `from/to` 契约迁移目前已改动运行时主链，但 tests 中仍有若干旧输入样式残留，后续若不清完会造成类型噪音，掩盖真实运行问题。
- msg id 的 prepend/strip 设计在代码层是自洽的，但实际宿主发送链路可能没有按 text part 预期消费，导致“发给模型前没带全”“最终显示位置错位”等现象继续存在。
- 若用户继续要求立即用“新工具” mark，需要明确说明：当前会话可能仍是旧 tool registry；否则会混淆“代码目标态”和“当前会话真实可调用接口”。
