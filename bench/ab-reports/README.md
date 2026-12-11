# A/B 报告

`npm run eval:monotonic` 默认将真实两臂跑分及裁决写入本目录的 `monotonic-ab.json`，可用 `--out` 指定正式报告路径。需要真实模型凭据及 Linux 上可用的 Docker/Podman 隔离；条件缺失时不生成成功报告。

## 2026-12-09 真实配对结果

[GitHub Actions 运行](https://github.com/mylong227/omniharness-kernel/actions/runs/48249644493)已完成：使用本机既有 `swj / deepseek_v4_flash` 配置，模型 `deepseek-v4-flash`、Responses 协议；Linux 容器隔离，Node `v22.23.5`。本仓 40 个任务的容器参考解自检全部通过，随后两臂各跑完整 40 任务、`k=1`、`maxSteps=40`，沿用任务目录预算与超时。

| 臂 | 模式 | 成功任务 | pass@1 | 任务 token |
| --- | --- | --- | --- | --- |
| A | plan（当前默认） | 39/40 | 97.5% | 1,449,428 |
| B | monotonic | 38/40 | 95.0% | 1,435,462 |

B 少成功 1 题，token 比 A 少约 0.96%；本轮 `flipEligible=false`，保留当前默认。这是每任务每臂一次运行的结果，不作统计显著性结论。

- A：`json-patch` 验收失败。
- B：`json-patch`、`rollback-journal`（L3）验收失败；两项回执均为 `agent-stopped`，后者缺少 `src/journal.js`。更细的停止原因未在回执中展开。
- 两臂的超时标记均为 false。回执里 `timeHorizon.overall.samples=0`（该轮跑分早于 `humanMinutes` 标注批次，任务无时长标注），故不能据此声称人类时间窗可靠率。后续 `bench/longtask-model-baseline.json` 已重算为 `samples=40`（见该文件 `reliability.timeHorizon`）。

> 历史回执的 `schema` 仍是改名前的 `omni-long-task-run/v1`。它们是**已入库的真实跑分证据**（由 `github-run.json` 的 SHA-256 逐文件锚定），因此不重写；`scripts/eval/longTasksCompare.ts` 对旧 schema 做**只读兼容**并逐条告警。

原始回执未修改：

- [配对裁决](review-ab/monotonic-ab.json)
- [A 臂完整回执](review-ab/monotonic-ab.json.armA.json)
- [B 臂完整回执](review-ab/monotonic-ab.json.armB.json)
- [来源与 SHA-256 校验](github-run.json)

评测内核运行时代码为 `7b72f3e859d28e7e30f54a110ebb8db419845a0e`；后续 `7c904b94` 只收敛验证范围与文档，没有修改该运行时代码。原始 artifact、任务集合、成功率和 token 合计已逐项核对。

首次使用本机默认 `gpt-5.5` 的[预检运行](https://github.com/mylong227/omniharness-kernel/actions/runs/48248939153)返回 `model_not_found`，未进入任务评测；改用既有 DeepSeek 配置后完成本轮。两次运行的临时模型 Secret 均已删除并读回确认，凭据不入库。

长任务回执的 `reliability.timeHorizon` 由实际任务及 run 生产；未标注 `humanMinutes` 的任务不进入时间窗统计（从未达标的档位报 `undefined`，不再伪造 `0` 分钟）。
