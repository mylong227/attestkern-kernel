import { AbMetrics,type AbRun,type AbSummary } from "../abMetrics.ts";
import type { LongTaskAggregate } from "./longTaskAggregate.ts";

/**
 * 统计口径（**复用** `AbMetrics`：本类只做任务级聚合，不重写 pass@k / pass^k / tokensPerSolved 公式）。
 */
export class LongTaskMetrics {
  /**
   * 汇总一组 run（直接委托 AbMetrics）。
   * @param runs 运行结果。
   * @returns 与 harnessAb 同口径的汇总。
   */
  public static summarizeTask(runs: readonly AbRun[]): AbSummary {
    return AbMetrics.summarize(runs);
  }

  /**
   * 任务集聚合：pass@1 = 总成功/总运行；pass@k / pass^k = 任务级占比；token 口径复用 AbMetrics。
   * @param tasks 每任务的 id 与其 k 次运行。
   * @returns 聚合结果。
   */
  public static aggregate(
    tasks: readonly { readonly id: string; readonly runs: readonly AbRun[] }[],
  ): LongTaskAggregate {
    const summaries = tasks.map((task) => ({
      id: task.id,
      summary: AbMetrics.summarize(task.runs),
    }));
    const total = AbMetrics.summarize(tasks.flatMap((task) => [...task.runs]));
    const count = summaries.length;
    return {
      tasks: count,
      runs: total.runs,
      successes: total.successes,
      passAt1: total.runs === 0 ? 0 : total.successes / total.runs,
      passAtK: count === 0 ? 0 : summaries.filter((item) => item.summary.passAtK).length / count,
      passAllK: count === 0 ? 0 : summaries.filter((item) => item.summary.passAllK).length / count,
      tokens: total.tokens,
      tokensPerSolved: total.tokensPerSolved,
      wallMs: total.wallMs,
    };
  }
}
