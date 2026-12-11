import type { KernelHealthProblem, KernelHealthStatus } from "../../../contracts/ports/composition/kernelHealth.ts";

/** 单分区探测结论（内部形状）。 */
export interface SectionResult {
  readonly status: KernelHealthStatus;
  readonly problems: readonly KernelHealthProblem[];
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}
