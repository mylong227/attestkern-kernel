import type { PackCapability } from "./packCapability.ts";
import type { PackFinding } from "./packFinding.ts";

/** 扫描结论。 */
export interface PackScanReport {
  /** 扫过的文件数。 */
  readonly scannedFiles: number;
  /** 逐条发现（按文件、行号排序，确定性）。 */
  readonly findings: readonly PackFinding[];
  /** 命中的能力集合（差异测试的"实际"侧）。 */
  readonly capabilities: readonly PackCapability[];
  /** 是否扫出 `critical`（分级里一票否决）。 */
  readonly hasCritical: boolean;
}
