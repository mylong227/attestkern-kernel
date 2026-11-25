
/** 一轮 RLVR 闭环的体检报告（覆盖率 / 准入 / 提案）。 */
export interface RlvrCycleReport {
  /** 本轮门禁裁决的候选总数。 */
  readonly candidates: number;
  /** 本轮最终晋升数（已过门禁 + RLVR + 准入 + 覆盖率闸）。 */
  readonly promoted: number;
  /** 本轮候选总数 − 晋升数（含门禁/RLVR/准入/覆盖率各级否决）。 */
  readonly rejected: number;
  /** 势函数覆盖率（真实可验证判定 / 样本数，0..1）；分桶口径下 = **最差工况桶**覆盖率。 */
  readonly coverage: number;
  /** 覆盖率诚实表述（低于阈值时为显式降级措辞；分桶口径下点名最差桶）。 */
  readonly honestNote: string;
  /** （S5）最差工况桶键（全局口径下为 undefined）。 */
  readonly coverageWorstBucket?: string | undefined;
  /** （S5）逐桶覆盖率明细（全局口径下为 undefined）。 */
  readonly coverageBuckets?:
    | readonly {
        readonly bucket: string;
        readonly samples: number;
        readonly coverage: number;
      }[]
    | undefined;
  /** 准入后种群去重率。 */
  readonly distinctRatio: number;
  /** 多样性塌缩告警（Echo Trap 风险）。 */
  readonly collapsed: boolean;
  /** 准入层当前退火温度（单调不升）。 */
  readonly temperature: number;
  /** 准入层累计失败记录数（失败模式挖掘的输入规模）。 */
  readonly failures: number;
  /** 失败模式挖掘产出的改进提案摘要（可为空）。 */
  readonly proposals: readonly string[];
}
