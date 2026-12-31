# A/B 报告

`npm run eval:monotonic` 默认将真实两臂跑分及裁决写入本目录的 `monotonic-ab.json`，可用 `--out` 指定正式报告路径。需要真实模型凭据及 Linux 上可用的 Docker/Podman 隔离；条件缺失时不生成成功报告。

## 回执格式与来源

> 历史回执的 `schema` 仍是改名前的 `omni-long-task-run/v1`。它们是**已入库的真实跑分证据**（由 `github-run.json` 的 SHA-256 逐文件锚定），因此不重写；`scripts/eval/longTasksCompare.ts` 对旧 schema 做**只读兼容**并逐条告警。

- [配对裁决](review-ab/monotonic-ab.json)
- [A 臂完整回执](review-ab/monotonic-ab.json.armA.json)
- [B 臂完整回执](review-ab/monotonic-ab.json.armB.json)
- [来源与 SHA-256 校验](github-run.json)

长任务回执的 `reliability.timeHorizon` 由实际任务及 run 生产；未标注 `humanMinutes` 的任务不进入时间窗统计（从未达标的档位报 `undefined`，不再伪造 `0` 分钟）。
