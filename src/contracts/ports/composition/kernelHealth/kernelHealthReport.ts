import type { KernelHealthSection } from "./kernelHealthSection.ts";

/** 内核哨兵健康报告（`kernel.diagnostics()` 的返回值）。 */
export interface KernelHealthReport {
  /** 生成时刻（ISO）。 */
  readonly generatedAt: string;
  /** 内核版本（package.json 同源）。 */
  readonly version: string;
  /** 进程存活时长（毫秒）。 */
  readonly uptimeMs: number;
  /** 分区（固定序：receipts/telemetry/budget/sessions/plugins/sandbox/context）。 */
  readonly sections: readonly KernelHealthSection[];
  /** 一行人读摘要（`ok` / `degraded(分区:码,…)`），嵌入者可直接打日志。 */
  readonly summary: string;
}
