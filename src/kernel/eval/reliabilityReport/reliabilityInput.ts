import { type AbRun } from "../abMetrics.ts";
import type { TimeHorizonReport } from "../longTaskCatalog/timeHorizonReport.ts";
import type { ReliabilityInjection } from "./reliabilityInjection.ts";
import type { ReliabilityMemory } from "./reliabilityMemory.ts";

/** 构建输入。 */
export interface ReliabilityInput {
  readonly runs: readonly AbRun[];
  readonly injection?: ReliabilityInjection | undefined;
  readonly memory?: ReliabilityMemory | undefined;
  /** R5：时间窗计量（可选；缺省不写入报告）。 */
  readonly timeHorizon?: TimeHorizonReport | undefined;
  /** 失败分类计数（键为分类名，值为次数）。 */
  readonly failureTaxonomy?: Readonly<Record<string, number>> | undefined;
}
