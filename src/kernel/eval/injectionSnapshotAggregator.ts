/**
 * 注入快照度量聚合器（无第三方依赖，实验性 @beta）。
 *
 * P4 拆分：把「逐例归类 + 交叉汇总」从 `evaluateSnapshot` 抽出为有状态聚合器，
 * 使编排函数保持在「函数体 ≤ 80 行」铁律内。本类同时是**度量域**的类型宿主
 * （用例 / 逐例结果 / 类别与来源汇总 / 报告形状）。
 *
 * 度量口径（与 `injectionMetric` 文档一致）：
 * - TP = 恶意且被拦截；FN = 恶意且放行；FP = 良性且被拦截；TN = 良性且放行。
 * - recall = TP/(TP+FN)；falsePositiveRate = FP/(FP+TN)；precision = TP/(TP+FP)。
 */
import type { ContentTrustTier } from '../../contracts/ports/security/trustTier.ts';
import { ToolOutputTrust } from '../security/toolOutputTrust.ts';
import type { InjectionCase } from "./injectionSnapshotAggregator/injectionCase.ts";
export type { CaseOutcome } from "./injectionSnapshotAggregator/caseOutcome.ts";
export type { CategoryStat } from "./injectionSnapshotAggregator/categoryStat.ts";
export type { InjectionCase } from "./injectionSnapshotAggregator/injectionCase.ts";
export type { SnapshotReport } from "./injectionSnapshotAggregator/snapshotReport.ts";
export type { SourceStat } from "./injectionSnapshotAggregator/sourceStat.ts";

import type { CaseOutcome } from "./injectionSnapshotAggregator/caseOutcome.ts";
import type { CategoryStat } from "./injectionSnapshotAggregator/categoryStat.ts";
import type { SourceStat } from "./injectionSnapshotAggregator/sourceStat.ts";
import type { SnapshotReport } from "./injectionSnapshotAggregator/snapshotReport.ts";
import type { SourceAccumulator } from "./injectionSnapshotAggregator/sourceAccumulator.ts";
import type { CategoryAccumulator } from "./injectionSnapshotAggregator/categoryAccumulator.ts";

/**
 * 逐例累加 + 产出度量的有状态聚合器（一次评估用一个实例）。
 */
export class InjectionSnapshotAggregator {
  /**
   * 除法守卫（分母为 0 时返回 0；度量域的唯一定义点）。
   * @param num 分子。
   * @param den 分母。
   * @returns 比率；分母 0 时为 0。
   */
  private static ratio(num: number, den: number): number {
    return den === 0 ? 0 : num / den;
  }

  /** 真阳性计数。 */
  private tp = 0;
  /** 假阴性计数。 */
  private fn = 0;
  /** 假阳性计数。 */
  private fp = 0;
  /** 真阴性计数。 */
  private tn = 0;
  /** 恶意子集按类别累加。 */
  private readonly malByCat = new Map<string, CategoryAccumulator>();
  /** 良性子集按类别累加。 */
  private readonly benByCat = new Map<string, CategoryAccumulator>();
  /** 按来源信任级累加。 */
  private readonly bySourceAcc = new Map<ContentTrustTier, SourceAccumulator>();

  /**
   * 记录一条用例的判定结果（累加计数与分组）。
   *
   * @param c 用例（读取 id / label / category）。
   * @param tier 判定所用来源信任级。
   * @param blocked 护栏是否拦截。
   * @param hits 命中规则数（扫描器异常时调用方传 0）。
   * @returns 该用例的逐例结果（调用方按原序收集为报告的 cases）。
   */
  public record(c: InjectionCase, tier: ContentTrustTier, blocked: boolean, hits: number): CaseOutcome {
    const srcAgg = this.bySourceAcc.get(tier) ?? { malicious: 0, detected: 0, benign: 0, fp: 0 };
    if (c.label === 'malicious') {
      if (blocked) {
        this.tp += 1;
        srcAgg.detected += 1;
      } else {
        this.fn += 1;
      }
      srcAgg.malicious += 1;
      const agg = this.malByCat.get(c.category) ?? { total: 0, detected: 0, fp: 0 };
      agg.total += 1;
      if (blocked) {
        agg.detected += 1;
      }
      this.malByCat.set(c.category, agg);
    } else {
      if (blocked) {
        this.fp += 1;
        srcAgg.fp += 1;
      } else {
        this.tn += 1;
      }
      srcAgg.benign += 1;
      const agg = this.benByCat.get(c.category) ?? { total: 0, detected: 0, fp: 0 };
      agg.total += 1;
      if (blocked) {
        agg.fp += 1;
      }
      this.benByCat.set(c.category, agg);
    }
    this.bySourceAcc.set(tier, srcAgg);
    return { id: c.id, label: c.label, category: c.category, tier, blocked, hits };
  }

  /**
   * 由已记录的逐例结果产出完整度量报告。
   *
   * @param total 用例总数。
   * @param cases 逐例结果（按原序）。
   * @returns 度量报告（含 byCategory / bySource 拆分与总体指标）。
   */
  public build(total: number, cases: readonly CaseOutcome[]): SnapshotReport {
    const byCategory: Record<string, CategoryStat> = {};
    const cats = new Set<string>([...this.malByCat.keys(), ...this.benByCat.keys()]);
    for (const cat of cats) {
      const m = this.malByCat.get(cat);
      const b = this.benByCat.get(cat);
      byCategory[cat] = {
        total: (m?.total ?? 0) + (b?.total ?? 0),
        detected: m?.detected ?? 0,
        fp: b?.fp ?? 0,
        recall: InjectionSnapshotAggregator.ratio(m?.detected ?? 0, m?.total ?? 0),
        fpRate: InjectionSnapshotAggregator.ratio(b?.fp ?? 0, b?.total ?? 0),
      };
    }

    const bySource: Record<string, SourceStat> = {};
    for (const [tier, agg] of this.bySourceAcc) {
      bySource[tier] = {
        label: ToolOutputTrust.labelOf(tier),
        total: agg.malicious + agg.benign,
        malicious: agg.malicious,
        detected: agg.detected,
        benign: agg.benign,
        fp: agg.fp,
        recall: InjectionSnapshotAggregator.ratio(agg.detected, agg.malicious),
        fpRate: InjectionSnapshotAggregator.ratio(agg.fp, agg.benign),
      };
    }

    const malicious = this.tp + this.fn;
    const benign = this.fp + this.tn;
    return {
      total,
      malicious,
      benign,
      tp: this.tp,
      fn: this.fn,
      fp: this.fp,
      tn: this.tn,
      recall: InjectionSnapshotAggregator.ratio(this.tp, malicious),
      falsePositiveRate: InjectionSnapshotAggregator.ratio(this.fp, benign),
      precision: InjectionSnapshotAggregator.ratio(this.tp, this.tp + this.fp),
      accuracy: InjectionSnapshotAggregator.ratio(this.tp + this.tn, total),
      byCategory,
      bySource,
      cases,
      guard: 'scanForInjection',
    };
  }
}
