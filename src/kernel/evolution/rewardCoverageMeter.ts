/**
 * 势函数覆盖率体检（T5.1 · RLVR 训练信号健康度）。
 *
 * 解决的问题：可验证奖励 fail-closed 把「真判负」（命令真实跑了、退出码非 0）与
 * 「不可验证」（命令缺失 / 运行器抛错 / 空测试集 → 记 0）混同为同一个 0。奖励为 0 的
 * 样本里混着多少「根本没验过」的，决定了这批训练信号的**可信密度**——势函数覆盖率。
 *
 * 产出：
 * - 覆盖率 = 真实可验证判定的样本占比（verify 过 0/1 也算覆盖，0 不是原罪，没验过才是）；
 * - 报告附**诚实降级表述**（禁止把稀疏信号说成有效 RLVR 信号）。
 *
 * @maturity L1 — 覆盖率计量是真实统计（非启发），判定阈值是约定而非定理
 * @maturityEvidence tests/unit/rewardCoverageMeter.test.ts
 */

import type { RewardVerdict } from '../../contracts/ports/runtime/evolution/rewardVerdict.ts';

/**
 * 单个样本的奖励判定明细（Wave B 起定义在端口层：`ports/runtime/evolution/rewardVerdict.ts`）。
 * 此处**再导出**，Wave A 的既有调用点与判据零改动。
 */
export type { RewardVerdict };

/** 覆盖率达标线（约定值）：低于此线必须使用降级表述。 */
export { CommandRewardProbe } from "./rewardCoverageMeter/commandRewardProbe.ts";
export type { CoverageMeter } from "./rewardCoverageMeter/coverageMeter.ts";
export type { CoverageReportSurface } from "./rewardCoverageMeter/coverageReportSurface.ts";
export type { CoverageSnapshot } from "./rewardCoverageMeter/coverageSnapshot.ts";
export { RewardCoverageReport } from "./rewardCoverageMeter/rewardCoverageReport.ts";
export { COVERAGE_THRESHOLD } from './rewardCoverageThreshold.ts';

import type { CoverageSnapshot } from "./rewardCoverageMeter/coverageSnapshot.ts";

/**
 * 覆盖率计量器：包装带明细的奖励探针，逐样本记账，随时出体检报告。
 */
export class RewardCoverageMeter {
  /** 已记录样本数（体检数据源；只累计计数，不保留逐条明细）。 */
  private samples = 0;
  /** 已记录的可验证样本数。 */
  private verifiedSamples = 0;
  /**
   * 包装探针为普通数值奖励（记录明细，只透出数值；fail-closed 同原口径）。
   * @param probe 带判据明细的命令探针（或任何 InstrumentedReward 形状的对象）
   * @returns 与既有 VerifiableRewardFn 兼容的数值奖励
   */
  public wrap(probe: {
    verify(candidate: unknown): Promise<RewardVerdict>;
  }): (candidate: unknown) => Promise<number> {
    return async (candidate) => {
      const verdict = await RewardCoverageMeter.verdictOf(probe, candidate);
      this.record(verdict);
      return verdict.reward;
    };
  }

  /**
   * fail-closed 探针求值（口径单点：`wrap` 与分桶计量器共用同一份异常归口）。
   * @param probe 带判据明细的探针
   * @param candidate 候选
   * @returns 判据明细（探针抛错 → `unverifiable:throw`，绝不外抛）
   */
  public static async verdictOf(
    probe: { verify(candidate: unknown): Promise<RewardVerdict> },
    candidate: unknown,
  ): Promise<RewardVerdict> {
    try {
      return await probe.verify(candidate);
    } catch (err) {
      return { reward: 0, verifiable: false, reason: `unverifiable:throw:${String(err)}` };
    }
  }

  /**
   * 记账一条判据明细（分桶计量器共用：同一探针**只跑一次**，同一结论记进多个计量器）。
   * @param verdict 判据明细
   * @returns 无返回值（void）
   */
  public record(verdict: RewardVerdict): void {
    // 只累计计数（2026-11-10 内存审计）：报告与 delta 只需要样本数/可验证数，
    // 旧实现把每条 verdict 永久 append 进数组，长跑进程里随样本数无界增长。
    this.samples += 1;
    if (verdict.verifiable) this.verifiedSamples += 1;
  }

  /**
   * 出覆盖率体检报告。
   * @returns 覆盖率报告值对象（含诚实表述 getter）
   */
  public report(): RewardCoverageReport {
    return new RewardCoverageReport(this.samples, this.verifiedSamples);
  }

  /**
   * 当前累计计数快照。
   * @returns 样本数 / 可验证数
   */
  public snapshot(): CoverageSnapshot {
    return { samples: this.samples, verified: this.verifiedSamples };
  }

  /**
   * 自 `since` 以来的覆盖率（轮次差分；不重置累计值）。
   * @param since 上一轮快照
   * @returns 本轮覆盖率报告
   */
  public reportDelta(since: CoverageSnapshot): RewardCoverageReport {
    const now = this.snapshot();
    return new RewardCoverageReport(
      Math.max(0, now.samples - since.samples),
      Math.max(0, now.verified - since.verified),
    );
  }

  /**
   * 清空记录（新一轮体检）。
   * @returns 无返回值（void）。
   */
  public reset(): void {
    this.samples = 0;
    this.verifiedSamples = 0;
  }
}

import { RewardCoverageReport } from "./rewardCoverageMeter/rewardCoverageReport.ts";
