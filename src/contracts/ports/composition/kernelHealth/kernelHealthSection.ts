import type { KernelHealthStatus } from './kernelHealthStatus.ts';
import type { KernelHealthProblem } from "./kernelHealthProblem.ts";

/** 单分区报告。 */
export interface KernelHealthSection {
  /** 分区名（`receipts` / `telemetry` / `budget` / `sessions` / `plugins` / `sandbox`）。 */
  readonly name: string;
  /** 状态。 */
  readonly status: KernelHealthStatus;
  /** 问题清单（ok/absent 时为空）。 */
  readonly problems: readonly KernelHealthProblem[];
  /** 分区明细（形状随分区；机器可读，缺省无）。 */
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}
