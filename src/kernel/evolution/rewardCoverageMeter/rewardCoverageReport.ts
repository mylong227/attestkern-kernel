import { COVERAGE_THRESHOLD } from '../rewardCoverageThreshold.ts';

/**
 * 覆盖率报告值对象：字段 + 诚实表述（D9：报告为 class，honestNote 是派生 getter）。
 */
export class RewardCoverageReport {
  /** 样本总数。 */
  public readonly samples: number;
  /** 真实可验证判定数（含 verified-pass 与 verified-fail）。 */
  public readonly verified: number;
  /** 不可验证数（记 0 但并未真实验证）。 */
  public readonly unverifiable: number;
  /** 势函数覆盖率 = verified / samples（0..1）。 */
  public readonly coverage: number;

  /**
   * @param samples 样本总数
   * @param verified 可验证判定数
   */
  public constructor(samples: number, verified: number) {
    this.samples = samples;
    this.verified = verified;
    this.unverifiable = samples - verified;
    this.coverage = samples === 0 ? 0 : verified / samples;
  }

  /** 诚实表述 getter：覆盖率不足时给降级措辞（D7 纪律：不为达标而改口径）。 */
  public get honestNote(): string {
    const pct = (this.coverage * 100).toFixed(1);
    const line = (COVERAGE_THRESHOLD * 100).toFixed(0);
    if (this.coverage >= COVERAGE_THRESHOLD) {
      return `势函数覆盖率 ${String(pct)}%（≥${String(line)}%），RLVR 信号密度可用。`;
    }
    return `势函数覆盖率仅 ${String(pct)}%（<${String(line)}%）：信号稀疏，不得声称有效 RLVR 训练信号，进化按 fail-closed 保守处理。`;
  }
}
