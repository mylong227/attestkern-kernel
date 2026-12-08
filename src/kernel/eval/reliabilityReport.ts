import type { ReliabilityInjection } from "./reliabilityReport/reliabilityInjection.ts";
import type { TimeHorizonReport } from "./longTaskCatalog/timeHorizonReport.ts";
export type { ReliabilityInjection } from "./reliabilityReport/reliabilityInjection.ts";
export type { ReliabilityInput } from "./reliabilityReport/reliabilityInput.ts";
export type { ReliabilityMemory } from "./reliabilityReport/reliabilityMemory.ts";
export { ReliabilityReports } from "./reliabilityReport/reliabilityReports.ts";
export type { SignedReliabilityReport } from "./reliabilityReport/signedReliabilityReport.ts";

import type { ReliabilityMemory } from "./reliabilityReport/reliabilityMemory.ts";

/**
 * 运行级可靠性报告（可直接签名/复核；`pass^k` 为 τ-bench 口径）。
 *
 * 诚实边界：报告只汇总**传入的 run**；样本不足时 `sampleSize` 如实为小，不补零、不外推。
 */
export interface ReliabilityReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly sampleSize: number;
  readonly passAt1: number;
  readonly passAtK: boolean;
  readonly passAllK: boolean;
  readonly tokens: number;
  readonly wallMs: number;
  readonly tokensPerSolved: number | null;
  readonly injection?: ReliabilityInjection | undefined;
  readonly memory?: ReliabilityMemory | undefined;
  /** R5：时间窗 50%/80% 计量（跑分产出时随报告入库；缺省 undefined = 未跑时间窗） */
  readonly timeHorizon?: TimeHorizonReport | undefined;
  readonly failureTaxonomy?: Readonly<Record<string, number>> | undefined;
}
