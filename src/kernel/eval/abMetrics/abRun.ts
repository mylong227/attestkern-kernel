
/**
 * Harness A/B 的纯统计口径（2026-10-22 评测契约）。
 *
 * 为什么必须有独立口径：同一模型换 harness 常出现 2–10pp 的通过率差、token/solved 差 40×；
 * 单次跑分无法区分信号与噪声。这里只做**可复算**的汇总：
 * - `pass@k`：k 次里至少 1 次成功；
 * - `pass^k`：k 次全部成功（可靠性，τ-bench 口径）；
 * - `tokensPerSolved`：总 token / 成功次数（无成功时为 null，不臆造 0）。
 */
export interface AbRun {
  /** 任务是否成功（验收命令/文件断言通过）。 */
  readonly ok: boolean;
  /** 本 run 的 token 总量（无 usage 时为 0）。 */
  readonly tokens: number;
  /** 墙钟毫秒（含启动）。 */
  readonly wallMs: number;
  /** 步数（可选，便于定位「步数爆炸但最终成功」）。 */
  readonly steps?: number | undefined;
}
