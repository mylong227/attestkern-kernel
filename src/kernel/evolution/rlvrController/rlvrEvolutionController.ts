import type { Candidate, EvolutionController, PromotionVerdict } from "../../../contracts/ports/runtime/evolution.ts";
import { log } from "../../util/api/logging.ts";
import type { AdmissionResult } from "../promotionAdmission.ts";
import { PromotionAdmission } from "../promotionAdmission.ts";
import type { CoverageMeter, CoverageReportSurface, CoverageSnapshot } from "../rewardCoverageMeter.ts";
import type { RlvrCycleReport } from "./rlvrCycleReport.ts";

/**
 * RLVR 闭环控制器（晋升路径的最后一道闸）：内层跑「发现 → 门禁 → RLVR sample-filter-replay」，
 * 本类再把放行裁决依次送过 **多样性闸 → 退火接受 → 势函数覆盖率闸**，只有全过者才触发
 * `onPromote`；每轮输出体检报告（覆盖率 / 准入 / 提案）到 `evolution.rlvr.*` 观测行。
 *
 * 为什么必须由本类（而非内层）触发 `onPromote`：内层的晋升回调发生在门禁/RLVR 通过的那一刻，
 * 若把回调直接交给内层，准入两级闸就只是「事后观测」——本类持回调、内层不持，闸才真正在路径上。
 *
 * fail-closed：只做减法（绝不把未过的候选改成晋升）；覆盖率低于阈值即整轮不晋升。
 */
export class RlvrEvolutionController implements EvolutionController {
  /** 任务末自动进化标志（透传内层，真实控制 Agent 是否跑本轮）。 */
  public readonly autoRun: boolean;
  /** 内层控制器（发现 → 门禁 → RLVR 阶段）。 */
  private readonly inner: EvolutionController;
  /** 晋升准入器（多样性闸 + 退火接受 + 失败挖掘）。 */
  private readonly admission: PromotionAdmission;
  /** 覆盖率计量器（包装 RLVR 可验证奖励，逐样本记判据明细；口径全局或分桶）。 */
  private readonly meter: CoverageMeter;
  /** 势函数覆盖率下限（低于即整轮不晋升）。 */
  private readonly minCoverage: number;
  /** 真实晋升回调（仅准入全过者触发）。 */
  private readonly onPromote?: ((candidate: Candidate) => void) | undefined;
  /** 最近一轮体检报告。 */
  private lastReport: RlvrCycleReport | undefined;
  /** 上一轮结束时的计量器计数（cycle 用它做**本轮**差分，避免累计覆盖率关死后续晋升）。 */
  private coverageBaseline: CoverageSnapshot = { samples: 0, verified: 0, buckets: [] };

  /**
   * @param opts 内层控制器 / 准入器 / 覆盖率计量器（全局或分桶口径）/ 覆盖率下限 / 晋升回调
   */
  public constructor(opts: {
    readonly inner: EvolutionController;
    readonly admission: PromotionAdmission;
    readonly meter: CoverageMeter;
    readonly minCoverage: number;
    readonly onPromote?: ((candidate: Candidate) => void) | undefined;
  }) {
    this.inner = opts.inner;
    this.admission = opts.admission;
    this.meter = opts.meter;
    this.minCoverage = opts.minCoverage;
    this.onPromote = opts.onPromote;
    this.autoRun = opts.inner.autoRun;
  }

  /**
   * 评估单个候选（转发内层门禁，不涉及准入——准入只在 `cycle()` 的批量晋升路径上）。
   * @param candidate 待评估候选
   * @returns 门禁裁决
   */
  public evaluate(candidate: Candidate): Promise<PromotionVerdict> {
    return this.inner.evaluate(candidate);
  }

  /** 当前预算消耗（转发内层发现引擎）。
   * @returns 已生成候选数与上限
   */
  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return this.inner.budgetUsed();
  }

  /** 最近一轮体检报告（未跑过为 undefined）。
   * @returns 体检报告或 undefined
   */
  public report(): RlvrCycleReport | undefined {
    return this.lastReport;
  }

  /**
   * 跑一轮闭环：内层裁决 → 多样性闸 → 退火接受 → 覆盖率闸 → 晋升回调 + 体检报告。
   * @returns 重写后的裁决流（被任一闸否决者 promoted=false 且理由注明闸位）
   */
  public async cycle(): Promise<readonly PromotionVerdict[]> {
    const verdicts = await this.inner.cycle();
    // 覆盖率按**本轮**差分：meter 是长生命周期对象，直接 report() 会把历史样本算进来，
    // 一次早期坏批次会永久关死晋升。差分不重置 meter，故 report()/观测仍是累计口径。
    const coverage = this.meter.reportDelta(this.coverageBaseline);
    this.coverageBaseline = this.meter.snapshot();
    const admitted = this.admission.admit(verdicts);
    const blocked = coverage.coverage < this.minCoverage;
    const final = blocked ? this.blockByCoverage(admitted.verdicts, coverage) : admitted.verdicts;
    for (const verdict of final) {
      if (verdict.promoted) this.onPromote?.(verdict.candidate);
    }
    this.lastReport = this.summarize(verdicts, final, admitted, coverage);
    this.emit(this.lastReport);
    return final;
  }

  /**
   * 覆盖率 fail-closed：覆盖率低于下限即整轮不晋升（诚实降级口径写进否决理由）。
   * @param verdicts 准入后的裁决流
   * @param coverage 覆盖率报告
   * @returns 重写后的裁决流（原本晋升者全部改为未晋升）
   */
  private blockByCoverage(
    verdicts: readonly PromotionVerdict[],
    coverage: CoverageReportSurface,
  ): readonly PromotionVerdict[] {
    return verdicts.map((v) =>
      v.promoted
        ? {
            ...v,
            promoted: false,
            reason: `${String(v.reason)}；覆盖率闸否决晋升：${String(coverage.honestNote)}`,
          }
        : v,
    );
  }

  /**
   * 汇总本轮体检报告。
   * @param all 内层原始裁决流
   * @param final 各级闸之后的裁决流
   * @param admitted 准入结果
   * @param coverage 覆盖率报告
   * @returns 体检报告
   */
  private summarize(
    all: readonly PromotionVerdict[],
    final: readonly PromotionVerdict[],
    admitted: AdmissionResult,
    coverage: CoverageReportSurface,
  ): RlvrCycleReport {
    const promoted = final.filter((v) => v.promoted).length;
    return {
      candidates: all.length,
      promoted,
      rejected: all.length - promoted,
      coverage: coverage.coverage,
      honestNote: coverage.honestNote,
      coverageWorstBucket: coverage.worstBucket,
      coverageBuckets: coverage.bucketCoverage,
      distinctRatio: admitted.distinctRatio,
      collapsed: admitted.collapsed,
      temperature: this.admission.temperature,
      failures: this.admission.failureCount,
      proposals: admitted.proposals.map((p) => p.summary),
    };
  }

  /**
   * 输出本轮体检（观测是尽力而为：任何异常都不连累主任务）。
   * @param report 体检报告
   * @returns 无返回值（void）
   */
  private emit(report: RlvrCycleReport): void {
    try {
      log.info('evolution.rlvr.cycle', { ...report });
      if (report.coverage < this.minCoverage) {
        log.warn('evolution.rlvr.coverage.low', {
          coverage: report.coverage,
          honestNote: report.honestNote,
        });
      }
      if (report.collapsed) {
        log.warn('evolution.rlvr.diversity.collapse', {
          distinctRatio: report.distinctRatio,
        });
      }
    } catch {
      // 观测失败不影响进化结果（fail-closed 旁路）
    }
  }
}
