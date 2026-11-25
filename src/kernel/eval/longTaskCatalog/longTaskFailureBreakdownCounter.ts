import type { LongTaskFailureBreakdown } from "./longTaskFailureBreakdown.ts";
import type { LongTaskRun } from "./longTaskRun.ts";

/**
 * 失败模式聚合（2026-10-25）：pass^k 只说“失败”，这里回答“为什么失败”。
 * 同一次运行可能同时命中多个模式（例如超时 + 非零退出），各模式独立计数。
 */
export class LongTaskFailureBreakdownCounter {
  /**
   * @param tasks 每任务的运行结果。
   * @returns 失败模式计数。
   */
  public static summarize(
    tasks: readonly { readonly runs: readonly LongTaskRun[] }[],
  ): LongTaskFailureBreakdown {
    const runs = tasks.flatMap((task) => [...task.runs]);
    return {
      runs: runs.length,
      failed: runs.filter((run) => !run.ok).length,
      timedOut: runs.filter((run) => run.timedOut).length,
      verifyFailed: runs.filter((run) => !run.verifyOk).length,
      missingFiles: runs.filter((run) => run.missingFiles.length > 0).length,
      nonzeroExit: runs.filter((run) => run.exitCode !== 0).length,
    };
  }
}
