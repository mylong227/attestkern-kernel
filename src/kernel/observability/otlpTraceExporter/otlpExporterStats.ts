
/**
 * 导出器**自观测快照**（G24，2026-10-03 第十轮）。
 *
 * ## 为什么需要它
 *
 * `flush()` 的契约是"失败静默、绝不反噬业务"——这是对的，但它让**丢弃变成不可见**：
 * 一个打错端点的部署会安静地跑几天，没人知道 span 全丢了。本快照把丢弃变成**数字**：
 * 只读字段、无样本给 0、不发警告、不改任何业务分支（照抄本仓 `CacheHitRateCollector` 的范式，
 * 包括"把『没跑过』与『跑过且全丢』区分开"这一点——靠 `batchesSent + batchesDropped == 0` 表达）。
 */
export interface OtlpExporterStats {
  /** 成功送达的批次数（HTTP 视为成功，见 `flush` 的判定）。 */
  readonly batchesSent: number;
  /** 被丢弃的批次数（网络异常或 HTTP 明确失败）。 */
  readonly batchesDropped: number;
  /** 成功送达的 span 数。 */
  readonly spansSent: number;
  /** 被丢弃的 span 数（**这就是"静默丢弃"的计量**）。 */
  readonly spansDropped: number;
  /** 最近一次丢弃原因（`network` / `http_<状态码>`）；从未丢弃时缺省。 */
  readonly lastDropReason?: string;
}
