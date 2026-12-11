/** CLI 选项。 */
export interface LongTaskCliOptions {
  /** 每任务运行次数（k）。 */
  readonly k: number;
  /** 只打印计划，不调模型。 */
  readonly dryRun: boolean;
  /** 自检：fixture + 参考解 + 验证器（不调模型、不需要 key）。 */
  readonly selfCheck: boolean;
  /** 是否给 CLI 打开长时程协议（`ATTESTKERN_LONG_HORIZON=1` 等）。 */
  readonly longHorizon: boolean;
  /** 模型名（透传 CLI `--model`；缺省不覆盖）。 */
  readonly model: string | undefined;
  /** 任务目录（含 tasks/fixtures/verifiers/solutions）。 */
  readonly tasksDir: string;
  /** 报告输出文件（缺省 stdout）。 */
  readonly out: string | undefined;
  /** transcript 输出目录（缺省临时目录）。 */
  readonly transcriptsDir: string | undefined;
  /** 只跑这些任务 id（缺省全部）。 */
  readonly only: readonly string[] | undefined;
  /**
   * 每任务超时预算的**倍率**（默认 1，`--timeout-scale`）。
   *
   * 为什么需要它：任务规格里的 `timeoutMs`（多为 180 s）是**基准口径**，但真实模型的实际
   * 步进耗时随厂商/负载变化——用同一份规格跑不同模型时，超时会被误读成「能力不足」。
   * 倍率让评测者**显式**做预算敏感性对照（如 1× vs 2×），而不必改动任务规格；
   * 报告里会记录倍率，避免把放宽预算后的数字当成基准数字。
   */
  readonly timeoutScale: number;
}
