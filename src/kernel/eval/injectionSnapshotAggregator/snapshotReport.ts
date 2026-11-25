import type { CaseOutcome } from "./caseOutcome.ts";
import type { CategoryStat } from "./categoryStat.ts";
import type { SourceStat } from "./sourceStat.ts";

/** 全快照度量报告。 */
export interface SnapshotReport {
  /** 用例总数。 */
  readonly total: number;
  /** 恶意数。 */
  readonly malicious: number;
  /** 良性数。 */
  readonly benign: number;
  /** 真阳性。 */
  readonly tp: number;
  /** 假阴性。 */
  readonly fn: number;
  /** 假阳性。 */
  readonly fp: number;
  /** 真阴性。 */
  readonly tn: number;
  /** 检测率（恶性召回）。 */
  readonly recall: number;
  /** 误报率。 */
  readonly falsePositiveRate: number;
  /** 精度。 */
  readonly precision: number;
  /** 总准确率。 */
  readonly accuracy: number;
  /** 按类别拆分。 */
  readonly byCategory: Readonly<Record<string, CategoryStat>>;
  /** 按来源信任级拆分（P4）。 */
  readonly bySource: Readonly<Record<string, SourceStat>>;
  /** 逐用例结果。 */
  readonly cases: readonly CaseOutcome[];
  /** 所用护栏标识。 */
  readonly guard: string;
}
