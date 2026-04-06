# 下一步上下文：real-environment-testing-and-code-audit

日期：2026-04-06

## 核心目标

在已经完成 DESIGN 对齐 cutover、Task 1-12 实现、以及 Final Verification Wave 通过的基础上，把工作重心从“仓库内 hermetic 正确性”切换到“真实环境中的行为验证与代码审计”。目标状态不是继续补功能，而是确认当前实现放进更真实的宿主/运行环境后仍然符合 `DESIGN.md`，并系统性识别任何在仓库内 E2E 里不容易暴露的风险。

## 用户用意猜测

- [高置信] 用户现在最关心的是“把已经做完的东西收尾”，也就是停止继续扩写实现任务，转向更接近真实使用场景的验证和审计。（依据：用户原话“为你做的东西收尾，接下来我们要做实质性的真实环境测试与代码审计”）
- [高置信] 用户对“假绿”高度敏感，希望下一阶段不是再堆测试数量，而是检验真实宿主路径、真实插件加载、真实会话行为，以及对当前代码质量做更严肃的复盘。（依据：本轮多次强调“强验证”“防假绿思维”“实质性的真实环境测试与代码审计”）
- [中置信] 用户也希望把当前阶段正式收口，避免后续 agent 再把已完成的 Tasks 10-12 当成待实现内容重复折腾。（依据：同时要求“F1-F4勾掉”）

## 已确认事实

- 当前 plan `.sisyphus/plans/design-cutover-db-api-e2e.md` 中的 Task 1-12 都已经勾选完成，F1-F4 也已按用户明确要求勾选完成。（来源：`.sisyphus/plans/design-cutover-db-api-e2e.md`）
- 本轮实现完成了 Task 10、11、12，并分别形成了实际提交；在此基础上又为 Final Wave blocker 做了一个额外修复提交。（来源：`GIT_MASTER=1 git log --oneline --decorate -8`）
- 当前最新实现提交是 `74fd691`：`fix(runtime): restore tool replay and runtime delete admission`。（来源：`git log` 输出）
- Task 10 已经把 `SendEntryGate` 落到真实 file-lock 语义，把 `chat.params` 保持为 narrow scheduler seam，并通过 runtime tests 锁定 non-DCP bypass / lock wait 行为。（来源：`src/runtime/send-entry-gate.ts`、`src/runtime/chat-params-scheduler.ts`、`tests/e2e/runtime/*.test.ts`）
- Task 11 已经补齐 recovery / restart / delete admission matrix，并把 delete-style projection 调整为 terminal delete notice，而不是 referable compact-style block。（来源：`src/projection/rendering.ts`、`tests/e2e/recovery/*.test.ts`）
- Task 12 已经补齐 full success path，并把 seam probe 收束为“plugin load + seam logging”验证，而不是 correctness oracle。（来源：`tests/e2e/compact-success/full-success-path.test.ts`、`scripts/run-seam-probe.mjs`、`.sisyphus/notepads/design-cutover-db-api-e2e/decisions.md`）
- Final Wave 第一轮里，F1 的 oracle 审核被明确识别为“几乎没看代码就 approve”的无效审查；F2/F4 第一轮提出了两个实质 blocker：默认 runtime path 丢顶层 `tool` host messages、默认 plugin delete admission 被硬编码为 `false`。（来源：`background_output(bg_94e38ac1)`、`session_read(ses_29d295ee3ffejmBOcTNjYGCasn)`、`background_output(bg_6a02a393)`）
- 针对上述 blocker，`74fd691` 做了两件事：`src/runtime/session-history.ts` 现在保留顶层 `tool` host messages；`src/index.ts` 不再硬编码 `allowDelete: false`，而是读取 runtime config 的 `allowDelete`。（来源：`src/runtime/session-history.ts`、`src/index.ts`、`src/config/runtime-config.{jsonc,schema.json,ts}`）
- 为防止这两个 blocker 再次隐藏，新增了 `tests/e2e/runtime/shipped-runtime-regressions.test.ts`，它直接走默认 plugin entry，验证 shipped runtime path 的 tool replay 与 delete admission。（来源：`tests/e2e/runtime/shipped-runtime-regressions.test.ts`）
- 在最终 blocker fix 后，owner 侧再次实跑通过：`node --import tsx --test tests/e2e/runtime/shipped-runtime-regressions.test.ts`、`node --import tsx --test tests/e2e/compact-success/full-success-path.test.ts`、`node --import tsx --test tests/e2e/**/*.test.ts`、`node scripts/run-seam-probe.mjs`、`npm run typecheck`。（来源：本轮命令输出）
- Final Wave 重跑结果中，F1 rerun APPROVE、F3 rerun APPROVE、F4 rerun APPROVE；F2 rerun 通过 `session_read` 读取到了最终结论，结果为 APPROVE，且 blocker 为 none。（来源：`background_output(bg_ba3421ae)`、`background_output(bg_40a8b16a)`、`background_output(bg_4cae0457)`、`session_read(ses_29d295ee3ffejmBOcTNjYGCasn)`）
- 当前工作树里实现代码已经收口；未提交内容只包括 owner 勾选后的 plan 文件、未跟踪的 `.sisyphus/evidence/`，以及本上下文包文件本身。（来源：`git status --short`）

## 推断与判断

- [高置信] 当前仓库内的“实现阶段”已经结束，再继续在同一个计划里补实现会偏离用户此刻的意图；下一阶段应把注意力切换到真实环境验证和独立审计，而不是继续功能开发。（依据：Task/Final Wave 已全部完成 + 用户原话）
- [高置信] 下一轮最有价值的工作不是再补更多 hermetic test，而是验证真实宿主路径：插件在真实 OpenCode 运行环境中的 hook 触发、host history shape、sidecar/log/lock 路径、副作用可观测性、以及和真实会话数据的适配。（依据：F2/F4 的 blocker 都出在“shipped runtime path”，而不是低层模块测试）
- [中置信] 用户提到“代码审计”，这里很可能不是要再次做轻量 reviewer 波次，而是要做更重的、可对外负责的审查：例如 shipped path 与 DESIGN 契约的一致性、真实 host message shape 假设、插件入口安全性、配置面是否足够收敛。（依据：本轮已经经历过一轮 reviewer，并且用户仍然强调“实质性的真实环境测试与代码审计”）
- [中置信] 真实环境验证很可能会再次发现“仓库内 full E2E 全绿但 shipped path 在真实宿主里仍有缝隙”的问题，因为本轮已经发生过一次类似情况（tool replay / delete admission blocker）。（依据：Final Wave blocker 事实）

## 相关上下文入口

- `.sisyphus/plans/design-cutover-db-api-e2e.md` — 当前唯一执行计划；现在已经体现 Tasks 1-12 与 F1-F4 全部完成，适合作为阶段收口基线。
- `DESIGN.md` — 唯一权威规范；下一阶段任何真实环境测试和审计都应继续以它作为唯一判据。
- `src/index.ts` — 当前默认 plugin entry；真实环境测试应优先关注它实际装配的 seam services 和 admission/config 行为。
- `src/runtime/default-plugin-services.ts` — 默认 runtime assembly；真实环境里 shipped path 是否真的调用了正确的 scheduler / projector / tool gate，主要从这里看。
- `src/runtime/session-history.ts` — 本轮 Final Wave blocker 的关键修复点；下一阶段真实宿主历史 shape 审计的首要入口。
- `src/runtime/default-messages-transform.ts` — 默认 `messages.transform` projector 装配点；真实环境里 projection 是否拿到正确 sidecar/replay 输入，主要从这里看。
- `tests/e2e/runtime/shipped-runtime-regressions.test.ts` — 本轮新增的 shipped path regression test；是“真实环境测试前的最低仓库内防线”。
- `tests/e2e/compact-success/full-success-path.test.ts` — 当前 full success path 的最完整仓库内证明，适合作为后续真实环境验证的语义对照样本。
- `scripts/run-seam-probe.mjs` — 当前 seam probe 入口；它的边界已经被收紧为“load/logging only”，后续真实环境验证可以把它当辅助探针而不是 correctness proof。
- `.sisyphus/notepads/design-cutover-db-api-e2e/learnings.md` — 累积了 Task 10-12 与 Final Wave blocker/fix 的 durable learnings，尤其是 shipped runtime path 与 hermetic fake-green 风险。
- `.sisyphus/notepads/design-cutover-db-api-e2e/decisions.md` — 当前关于 seam probe 边界、Task 11 delete-style rendering、Task 10 runtime wiring 等关键决策的摘要入口。

## 项目相关概要

- 这个项目当前已经不是旧仓库兼容式修修补补，而是按 `DESIGN.md` 完成的 cutover 后新实现：host history / tool history 是真相源，SQLite sidecar 只保存 result groups、visible-id allocations 和 schema meta。
- 运行时主链路现在分成几条清晰 seam：
  - `compression_mark` 只负责记录单 range mark 意图；
  - `messages.transform` 是唯一 projection seam；
  - `chat.params` 只负责窄调度 metadata；
  - `tool.execute.before` 仍然是 tool seam，不是普通聊天 send gate 的替代物。
- 仓库内正确性目前主要由 hermetic E2E 套件保证，safe transport 是唯一被允许的模型执行通道；`scripts/run-seam-probe.mjs` 只证明 plugin load 与 seam logging，不证明 compaction correctness。
- 当前最值得关注的结构性事实是：真正容易出问题的不是低层 builder/repository，而是“默认 shipped runtime path 是否忠实承接这些低层契约”。本轮 Final Wave blocker 就发生在这里。

## 约束与边界

- 继续以 `DESIGN.md` 为唯一规范来源，不要因为真实环境测试就回退到旧项目兼容思路。（来源：用户长期约束 + plan）
- 看到旧残留时依然应优先删除/替换，而不是兼容。（来源：用户原话与 plan Rewrite policy）
- 不要把下一轮真实环境测试重新扩成新的实现计划；当前实现阶段已经收口，下一轮重点是验证与审计。（依据：用户原话）
- `scripts/run-seam-probe.mjs` 的边界已经被明确：它只能做 load/logging 辅助验证，不应再次被抬升为 correctness 证明。（来源：Task 12 decision + manual QA rerun 结论）
- `.sisyphus/evidence/` 仍然故意保持未跟踪状态，不要把它当作应提交代码改动的一部分。（来源：本轮多次工作树状态）

## 本轮明确避免事项

- 不要再盲信 reviewer，尤其是没有真正看代码/看运行结果的 oracle approve；本轮已经把第一次 F1 视为无效审查处理掉了。
- 不要把仓库内 full E2E 全绿误当成 shipped runtime path 一定正确；本轮 F2/F4 blocker 就是反例。
- 不要把 seam probe 重新表述成“已经证明真实正确性”；它只能证明 plugin load 与 seam logging 可观测。
- 不要把 `chat.params` 重新膨胀成 projection/rendering 或 ordinary-chat wait 入口；这条边界本轮一直在刻意维护。
- 不要把“delete allowed 能力已在 helper/tests 中成立”误当成“默认 plugin runtime path 已经支持”；这一点本轮专门补了 shipped runtime 修复和 regression test。

## 缺失信息 / 待确认输入

- 还没有一套明确的“真实环境测试”范围定义：是要在真实 OpenCode CLI / 会话里手工/半自动验证 plugin 行为，还是要接入更接近生产的长会话样本、日志抓取、真实 provider 观察。（原因：这会决定下一轮是偏运行验证还是偏环境搭建/观测工具建设）
- 还没有用户明示的“代码审计”完成标准：是偏 scope/design audit、security audit、maintainability audit，还是偏真实宿主契约审计。（原因：当前 reviewer 波次已通过，但用户显然还想做更实质的审计）
- 目前没有真实宿主会话样本或真实环境复现脚本被正式纳入仓库内事实；下一轮如果要做更实质的真实环境测试，需要明确测试样本、目标环境与可接受证据形式。（原因：否则容易再次退化成“只在仓库内测”）

## 风险与未决问题

- 即使当前 Final Wave 已通过，真实环境里仍可能出现宿主 `session.messages` shape 与仓库内 stub 假设不完全一致的问题，尤其是 `tool` / `assistant` / `parts` 的真实组合方式。（依据：本轮 blocker 正是 shipped runtime path 假设不完整）
- 普通聊天真正的 send-entry wait 语义，在宿主实际可插入点上的可实现程度，仍然值得在真实环境中再次验证。仓库内 Task 10 已经有 file-lock-backed helper 和 tests，但 reviewer 曾指出 shipped path 是否真正承接该语义需要更现实的确认。（依据：Final Wave 曾围绕 Task 10 出现争议）
- `allowDelete` 现在已经进入 runtime config，并且 shipped path 有 regression test，但它在真实环境里的 operator-facing 使用方式、与 reminder wording / prompt semantics 的组合，还没有经过真实宿主会话层面的验证。（依据：本轮修复主要是仓库内 shipped-path correctness）
- 如果下一轮真实环境测试发现问题，最容易复发的失败模式仍然是“模块测试全绿，但 default plugin wiring / host integration path 偏了”。这应被视为高优先级检查维度，而不是边角问题。
