# A/B 报告

`npm run eval:monotonic` 默认将真实两臂跑分及裁决写入本目录的 `monotonic-ab.json`，可用 `--out` 指定正式报告路径。需要真实模型凭据及 Linux 上可用的 Docker/Podman 隔离；条件缺失时不生成成功报告。

2026-12-09 本地预检：已有 `swj / gpt-5.5`（Responses）配置及凭据，Windows 主机未发现 Docker/Podman，WSL 未列出发行版；原评测入口的 Linux 容器前提未满足。未发送评测模型请求，未生成真实 A/B 结果，也未补造人类时长标注。凭据与本地预检收据不入库。

长任务回执的 `reliability.timeHorizon` 由实际任务及 run 生产；未标注 `humanMinutes` 的任务不进入时间窗统计。
