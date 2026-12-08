# A/B 报告

`npm run eval:monotonic` 默认将真实两臂跑分及裁决写入本目录的 `monotonic-ab.json`，可用 `--out` 指定正式报告路径。缺少模型凭据时不生成成功报告。本次代码修复没有运行付费模型跑分，也没有补造人类时长标注。

长任务回执的 `reliability.timeHorizon` 由实际任务及 run 生产；未标注 `humanMinutes` 的任务不进入时间窗统计。
