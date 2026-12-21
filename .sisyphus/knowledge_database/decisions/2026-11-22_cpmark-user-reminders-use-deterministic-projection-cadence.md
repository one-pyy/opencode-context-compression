## cpmark-user-reminders-use-deterministic-projection-cadence
Date: 2026-11-22

### Decision
cpmark 不再作为独立宿主消息发送器，而是 soft/hard reminder 的投影升级条件。每个 reminder 锚点按可见前缀判断 `del + comp > cpmarkThreshold + protected`；实际高位 reminder 的第 1、4、7……条在完整 no-op 与 inspect 工具结果后附加固定文案的 synthetic user，所有新 artifact 均不写入宿主历史。

### Rationale
基础 no-op 与 inspect 已提供动态指标、覆盖目标和选区清单，固定 cpmark user 则负责促使模型沿用这些信息立即行动并返回原任务，两者不是同义重复。按锚点前缀计算可避免后续全局过线改写早期 reminder；按实际高位 reminder 序号而不是请求次数计数，可让重放和重启保持确定。第 1、4、7 条兼顾过线后的即时强化与后续间歇性，避免高频 token cadence 下每条 reminder 都附加 user。

### Alternatives Considered
- 继续使用 `session.prompt(noReply: true)` 写入真实 user，并以 30000 token 滞回去重：会引入宿主次序、发送状态和历史持久化，不符合纯投影提醒的目标。
- 用 user 替换 no-op 本体：当前固定 user 文案依赖前置 inspect 和 no-op 中的动态预期，直接替换会丢失指导或要求重新合并文案。
- 每条高位 reminder 都附加 user：在较小重复 cadence 下噪声过高。
- 仅在第 3、6、9 条附加 user：首次强化会额外延迟，不如第 1、4、7 条连贯。

### Consequences
projection 需要同时累计 comp、del 和 protected 前缀，并在任一位置未过线时重置当前高位序号；普通消息不增加序号。后续追加消息不得改写未替换前缀中的 user 位置和序号，replacement 清理 reminder 时对应 user 一并消失，并按新的有效投影重建。旧 sidecar 激活状态和宿主发送路径不再参与新提醒；历史中已经写入的真实 cpmark user 保留并正常重放。provider 最终分组及 thinking 兼容性仍需 live verification，不能仅由 projection 单测替代。

Tags: #cpmark #projection #reminder #architecture #runtime
