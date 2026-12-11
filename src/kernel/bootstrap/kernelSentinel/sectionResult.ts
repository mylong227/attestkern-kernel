import type { KernelHealthProblem } from '../../../contracts/ports/composition/kernelHealth/kernelHealthProblem.ts';
import type { KernelHealthStatus } from '../../../contracts/ports/composition/kernelHealth/kernelHealthStatus.ts';

/** 单分区探测结论（内部形状）。 */
export interface SectionResult {
  readonly status: KernelHealthStatus;
  readonly problems: readonly KernelHealthProblem[];
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}
