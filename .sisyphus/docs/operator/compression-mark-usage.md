# `compression_mark` 工具使用说明（已实现）

## 文档定位

本文档承接旧 `.sisyphus/notepad/compression-mark-usage-guide.md` 的正式落点，描述当前 `compression_mark` 与 `compression_inspect` 工具的公共输入、使用方法、常见错误与适用场景。

## 工具作用

`compression_mark` 用于标记一段当前可见消息范围，要求系统在未来上下文中对这段内容执行压缩或删除风格处理，从而减少 prompt 体积，同时保留必要信息。

`compression_inspect` 用于查看一段当前可见消息范围内，哪些 compressible 消息还没有被已提交压缩结果覆盖，以及每条消息当前投影阶段计算出的 token 数。`mode="delete"` 时改为列出该范围内可参与 delete 选区的条目：已应用的 compact 摘要片段、protected 用户消息与其余 compressible 连续范围。

调用 `compression_inspect` 时，应将 `to` 设为当前最新可见消息 id；compact 模式下检查范围从当前投影中的首个 compressible 消息开始，`mode="delete"` 时从首个非 system 可见条目开始，两者都覆盖到该端点。

## 当前公共契约

### 必填字段

```json
{
  "mode": "compact",
  "from": "compressible_000123_ab",
  "to": "compressible_000130_q7",
  "hint": "保留本地修复及验证范围，远端未测，重复日志可省略"
}
```

### 字段说明

- `mode`
  - `"compact"`：压缩成信息更密集的保留块
  - `"delete"`：请求删除风格处理；是否允许取决于当前运行时 delete permission。目标行为与实施状态见 [删除契约](../compaction/allow-delete.md#实施状态)，选区前按 [主 agent 与本地文档职责](../compaction/allow-delete.md#主-agent-与本地文档职责) 核对信息保留和必要落盘。
- `from`
  - 起始可见消息 id，格式为 `<visible-type>_<seq6>_<base62>`；运行时按 `seq6 + base62` 定位端点
  - 端点可以是宿主消息（`protected` / `compressible`），也可以是 `referable` 区间标记；后者必须唯一匹配当前结果组的片段标记，再解析到它覆盖的来源消息
- `to`
  - 结束可见消息 id，格式为 `<visible-type>_<seq6>_<base62>`；运行时按 `seq6 + base62` 定位端点
  - 与 `from` 相同的宿主消息约束；跨已压缩范围选区时用包住该范围的宿主端点，并完整覆盖其中的摘要片段
- `hint`
  - 模型调用时必填。主模型确定工作记录的保留项、失效关系和可省略过程，压缩模型按原文核对事实与证据范围。历史数据仍兼容无提示的记录。

### `compression_inspect` 输入

```json
{
  "to": "compressible_000130_q7",
  "mode": "compact",
  "mergeAdjacent": true
}
```

`mode` 缺省为 `"compact"`，`mergeAdjacent` 缺省为 `true`。返回结果先是占位 `inspectId`，后续投影会替换为两级计数结构：referable replacement 切分外层 `sections`，protected 消息在 section 内切分连续 compressible `atoms`。

```json
{
  "ok": true,
  "sections": [
    {
      "from": "000123_ab",
      "to": "000128_ef",
      "totalTokens": 19467,
      "atomCount": 2,
      "atoms": [
        {
          "from": "000123_ab",
          "to": "000125_cd",
          "tokens": 12000
        },
        {
          "from": "000128_ef",
          "to": "000128_ef",
          "tokens": 7467
        }
      ]
    }
  ],
  "totalTokens": 19467
}
```

atom id 省略 `compressible_` 前缀，因为 atom 按定义都是 compressible；宿主端点的前缀只表示可见状态，直接用该 id 或补回 `<visible-type>_` 前缀都能定位到同一条宿主消息。

sections 按 `totalTokens` 从高到低排列。`tokens <= 0` 的 compressible 消息不会生成 atom；`atomCount=1` 时省略 `atoms` 字段，避免重复 outer `from/to`。

sections / atoms 只说明当前投影中的结构和 token 数。模型仍需判断结论是否明确、后续是否需要逐条细节，以及哪些范围适合调用 `compression_mark`；不要默认逐 atom 标记。

建议按任务或主题跨 atom、section 以及 delete 清单条目选择符合条件的连续范围，减少调用往返。范围可以经过 protected 用户消息，compact 保留其原文；涉及已应用摘要时须完整覆盖片段。成功的待处理标记视为已处理，已应用 compact 可以完整纳入更大范围；合法包含与冲突边界见 [标记包含冲突](../compaction/mark-tool-contract.md#标记包含冲突)。通过 hint 指定整个范围必须保留的关键内容，活跃细节、区间冲突或输入预算需要时才拆段。

设置 `mergeAdjacent=false` 时返回旧的逐消息明细：

```json
{
  "ok": true,
  "messages": [
    { "id": "000123_ab", "tokens": 6489 }
  ]
}
```

历史调用缺少 `mergeAdjacent` 时按 `true` 处理；这只改变重新投影时的派生 inspect 结果，不改变宿主历史、已有 mark 或压缩结果。

设置 `mode="delete"` 时返回按位置顺序排列的可选条目清单，用于挑选 delete 选区：

```json
{
  "ok": true,
  "mode": "delete",
  "entries": [
    { "kind": "fragment", "from": "referable_000002_wq", "to": "referable_000004_wq", "tokens": 1200 },
    { "kind": "user", "from": "000005_y9", "to": "000005_y9", "tokens": 0 },
    { "kind": "compressible", "from": "000012_ab", "to": "000020_cd", "tokens": 1234 }
  ],
  "totalTokens": 2434
}
```

- `kind=fragment` 的 `from` / `to` 就是该摘要片段的 `referable` 区间标记，可直接作为 `compression_mark` 端点；选区必须完整覆盖片段
- `kind=user` 与 `kind=compressible` 用宿主消息 id（省略类型前缀），可直接作为端点
- 条目 token 是当前可见文本的估算大小：`fragment` 报摘要，`user` 报用户正文，`compressible` 报当前未压缩文本；`totalTokens` 汇总清单中的条目。
- 该清单只描述当前可选结构，不代表这些范围已经满足删除标准；`mode="delete"` 也不做 `allowDelete` 准入判断，实际 delete 仍由 `compression_mark` 拒绝

## 如何选择消息范围

- 目标 id 来自**当前 projection 可见视图**，不是宿主内部任意原始字段。
- 当前可见 id 形如 `protected_000001_q7`、`compressible_000002_m2`、`referable_000003_w1`，不是 `msg_...`。
- `protected` / `compressible` / `referable` 前缀只表示当前可见状态；对宿主消息，只要前缀变化后 `seq6 + base62` 仍匹配同一条宿主消息，mark replay 仍可命中。
- `referable_...` 不是宿主消息 id，而是已应用压缩结果的区间标记：`seq6` 指向被压缩的来源范围。它可以作为 `compression_mark` 端点，但必须唯一匹配当前结果组的片段标记（过期或多义会被拒绝），也用于 `compression_recall` 与 `compression_inspect` 的定位；跨已压缩范围选区时，也可以改用包住该范围的宿主端点。
- `from` 和 `to` 是双闭区间端点；如果两者相同，范围就是这一条 visible message。
- 应优先选择已经完成、后续不太需要逐条引用的历史片段。
- 对最近几条消息、仍在进行中的任务或尚未收敛的问题，不应过早压缩。

## 推荐场景

- 长调试会话
- 探索性搜索过程
- 多轮试错但最终方案已经稳定
- 冗长上下文收集阶段

## 不推荐场景

- 最近仍在活跃使用的消息
- 含未解决问题的讨论
- 尚未完成的实现过程

## 常见错误

### 1. `from` / `to` 结构错误

必须同时提供起止 id。

### 2. 消息 id 来源错误

应使用当前 visible view 中的 id，而不是 canonical host message id、宿主内部原始字段，或旧文档里的 `msg_...` 形式。

### 3. `delete` 模式当前不允许

当当前运行时不允许 delete-style 行为时，应改用 `"compact"`。

## `hint` 的用法

选定范围后先完成常驻提示词的「压缩前任务」。`compression_mark` 工具说明的「如何写 hint」指导主模型写出具体判断。两种模式都把本次 `hint` 作为 `Compression hint:` 放在选区正文之前传给后台模型，不会自动把选区外的后续讨论一并送入。`hint` 本身不自动拼入替换正文；需要接手者知道的更正及其依据应明确写入，不能只说“按后面的决定处理”。

`hint` 优先决定保留哪些内容及详略，不决定谁有权改变任务。补充选区外更新时，写清是谁在什么范围内作了决定、替代了哪项旧说法。把助手建议、已获授权的动作、实际完成的结果与验收限制分开。

跨段选区时，hint 应明确指定关键事实、精确参数、用户约束、决定、证据限制和未决事项；有独立资料时附完整路径和用途。普通 compact 可直接保留选区内明确结论，无须先复制到文件；需要完整原件、跨会话交付或独立恢复的材料按用途维护已有载体，临时工作文档就地更新当前内容。完整规则见[内容保留与持久化](../compaction/mark-tool-contract.md#内容保留与持久化)。保留项必须进入最终 `compression_output`，仅出现在 `plan` 或 `explanation` 不算保留。hint 不能代替事实核对、伪造事实或把助手建议升级为用户授权；delete 的有效信息保留与留存要求见 [目标与保留标准](../compaction/allow-delete.md#目标与保留标准)。

### 三类 hint 指令

**1. 任务完成 / 已外化**

告诉压缩引擎某段工作已完成或中间材料已经转移到别处，中间步骤可以降级为超链接。

- `Task completed. Bug fixed. Compress to: root cause and fix. All investigation can be reduced to file paths only.`
- `Search dumps externalized to .sisyphus/tmp/work/search-2026-w19.md — keep path and purpose, drop dump bodies.`

**2. 必须保留**

命名必须保留的实体、决策或约束。压缩引擎会把被命名的项目视为 MUST KEEP，即使它们按默认原则可以被总结。

- `Preserve candidate names: Mini Shai-Hulud, NuGet malicious packages, Antel TuID, FastSim.`
- `Keep de-prioritization rationale for each rejected option.`
- `Preserve user-stated constraints and the final agreed scope.`

**3. 丢弃授权**

明确授权压缩引擎简化某类冗长内容。

- `Do not preserve each search result verbatim.`
- `Compress intermediate exploration steps.`
- `Summarize trial-and-error, detail only the final approach.`

### 如何写一个好的 hint

- 从你（调用者）的任务视角出发：哪些已完成、哪些还要复用、哪些只是过程证据
- 命名重要实体（路径、候选名、决策），不要用"保留重要内容"这种模糊措辞
- 如果有外化文件，明确说出路径和用途
- 可以混合三类指令于同一 hint

**示例组合**：

```
Task completed. Compress three-round hidden-CTI search output. Intermediate results externalized to .sisyphus/tmp/compression/2026-05-13_cti-search.md; keep path and purpose, do not preserve full search summaries. Preserve candidate names: Mini Shai-Hulud, malicious NuGet, Antel TuID, FastSim, Vietnam investment fraud, QLNX. Also preserve duplicate/de-prioritization decisions.
```

这个例子包含：任务完成声明、外化引用、命名保留清单、丢弃授权。

## 返回行为

成功时，工具会立即返回一个 `markId`，后续压缩/替换由异步运行时流程负责。

这意味着：

- 工具调用成功 ≠ 压缩结果已经立即可见
- 后续结果仍受 runner、gate、replacement 提交等运行时阶段影响

## 相关文档

- `../architecture/system-overview.md`
- `../compaction/compaction-lifecycle.md`
