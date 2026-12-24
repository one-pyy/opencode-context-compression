# 终端面板与完整会话分叉

## 文档定位

终端插件提供侧栏面板和 `/cpfork` 命令。两者与服务端压缩插件共用本机插件目录。

## 完整分叉 `/cpfork`

在已启用压缩插件、已有压缩库的空闲会话中执行 `/cpfork`。成功后自动进入新会话；若期间已离开原会话，则只提示新会话编号。原生 `/fork` 仍按宿主原有方式工作。

`src/runtime/cpfork.ts` 只读取得源库的一致快照，通过宿主 `session.fork` 复制整个会话。按位置核对两份完整历史的角色、创建时间和消息部件，允许宿主重新分配标识及改写原生压缩尾部指针。已有永久编号和后缀绑定到新的宿主消息，保留编号空洞。新会话按自己的历史重放标记，校验结果组和片段的来源范围，复制完整结果、应用状态和全局审视进度与次数。宿主数据库由 OpenCode 管理。

已应用的摘要在新会话首次请求时继续生效；已提交但未应用的结果仍按门槛生效。快照之后的后台任务、锁、通知和失败次数不跨会话继承。侧栏统计在新会话首次请求后刷新。两边后续操作相互独立。

源库缺失或审视提醒待写时，命令在创建分叉前停止。新库在独立临时目录事务写入、回读校验后原子发布，不覆盖已有库。若宿主已创建分叉但校验或发布失败，提示会话编号，不跳转，也不删除宿主历史。此时应留在原会话排查，不能假设新会话已经继承摘要。

验证入口：`tests/architecture/cpfork.test.ts` 检查连续分叉、编号空洞、首次投影、摘要端点重放、后续退役及失败保护。宿主联调应在隔离会话中确认命令出现、跳转和新库投影；终端历史本来就显示原文，不能据此判断模型收到的摘要。

## 是什么

`src/tui.tsx` 是压缩插件的 TUI 入口。它与服务端入口 `src/index.ts` 同属一个包，是两个入口（一个模块不能同时导出 `server` 和 `tui`）。它在右侧栏 `sidebar_content` 注册两个独立区块：

- `cache` / `tools`：最近 N 轮 prompt cache 命中率、每轮工具调用数柱状图，注册 `order: 60`，紧随 visual-cache（`order: 55`）之后。
- `Compression`：四档词元和全局审视进度，注册 `order: 110`，排在内置 `context` 面板（`order: 100`）之后。

四档 token（灰字）按「当前请求内容还能对它做什么」划分：

- `fixed`（不可压）：保护类（`system` / 短用户消息）+ `delete` 类 mark 的替换文本
- `del`（可delete）：`compact` 压缩后的摘要（referable result-group）
- `comp`（可压）：未被已应用 mark 覆盖、仍留在请求里的可压消息（text + tool）
- `think`（可压消息的 reasoning）：上述可压消息里的 reasoning token，单独显示

四者之和 = 当前实际请求内容。

`cache` / `tools` 原为独立的 `opencode-cache-spark` / `opencode-tool-spark` 插件，现已合并进本入口，不再单独注册。

## 数据通道

服务端在 `experimental.chat.messages.transform` 末尾汇总当前投影和审视进度，原子写入：

```text
<plugin-root>/state/<session-id>.stats.json
```

字段：`protectedTokenCount`、`deletableTokenCount`、`compressibleTokenCount`、`reasoningTokenCount`、`updatedAt`。计算口径（`src/runtime/compression-stats.ts`）：

- `protectedTokenCount` = 保护类 canonical 消息 token + `delete` 类 result-group 替换文本 token
- `deletableTokenCount` = `compact` 类 result-group（`visibleKind=referable`）摘要 token
- `compressibleTokenCount` = 仍留在投影里的可压 canonical 消息 token（`policy.tokenCount`，含工具输入/输出）
- `reasoningTokenCount` = 上述可压消息里的 reasoning token（单独一行显示，不并入 comp）

`review 75% / 3次` 表示本周期已积累阈值的 75%，已成功写入 3 条提醒。`globalReviewProgressPercent` 向下取整，待写时最多显示 100%；`globalReviewCount` 统计写入次数，不是模型回答次数。成功写入后刷新为 0% 和新的次数。计算依据见[全局审视](../compaction/reminder-system.md#大批量替换后的全局审视)。

token 估算：可压 canonical 用 `policy.tokenCount`（插件自己的口径，含工具输入/输出，**不含 reasoning**）；reasoning 用 `estimateReasoningTokens` 单独估算；保护类与摘要文本用 `estimateTextTokensWithService`（服务不可用时退回字符近似 `ceil(len/4)`）。该函数为 async，估算器可注入（测试用字符近似，避免依赖服务）。

TUI 侧按 session 读取该文件；文件不存在时显示 `no data`。写入用临时文件 + rename，避免读到半写内容。

## 启用

`~/.config/opencode/tui.json` 的 `plugin` 数组加入本入口（通过 `~/.config/opencode/plugins/` 下的符号链接）：

```json
["./plugins/context-compression-tui.tsx", { "cacheBuckets": 20, "toolBuckets": 20 }]
```

服务端入口仍留在 `opencode.jsonc` 的 `plugin` 数组。改动后需重启 OpenCode。

## 边界

- 面板只读 `state/*.stats.json`，不参与压缩决策。
- 服务端未加载时无 stats 文件，面板显示 `no data`。
- 每 session 一个 stats 文件，随每次 transform 覆盖。
