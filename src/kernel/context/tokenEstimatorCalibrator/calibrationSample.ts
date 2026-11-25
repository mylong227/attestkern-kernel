
/**
 * token 估算校准器（CTX-02，2026-10-20）。
 *
 * 不引真 tokenizer（会破坏“运行时极简”），而是把**已观测的估算值 vs 端点实际值**收进来，
 * 产出 median/p90 误差与建议系数。调用方可用它决定是否收紧压缩阈值。
 */
export interface CalibrationSample {
  /** 本地估算 token。 */
  readonly estimated: number;
  /** 端点实际 token。 */
  readonly actual: number;
}
