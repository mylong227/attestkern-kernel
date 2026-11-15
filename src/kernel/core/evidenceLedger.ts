import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import {
  CitationChecker,
  type CitationSuccess,
  type CitationVerdict,
} from './citationChecker.ts';
import { ToolCallPairs } from './toolCallPairs.ts';

/** 证据账本摘要（VER-02）。 */
export interface EvidenceSummary {
  /** 本回合是否发起过工具调用。 */
  readonly hasToolCalls: boolean;
  /** 本回合是否有成功的工具结果。 */
  readonly hasSuccessfulTool: boolean;
  /** 本回合是否产生了任何工具结果（没有结果时无法判断“全失败”）。 */
  readonly hasToolResults: boolean;
  /** 成功工具名（去重、按出现顺序）。 */
  readonly successfulTools: readonly string[];
  /** 失败工具结果条数。 */
  readonly failedTools: number;
}

/**
 * 证据账本（VER-02，2026-10-20）。
 *
 * 口径刻意保守：只把“本回合成功的工具结果”算证据；纯问答（没有工具调用）不惩罚；
 * 有工具调用但全部失败时，模型仍可给出文本，但完成状态不能是 `passed`。
 * 它不是“任务成功”的证明，只是“至少有一个可复核动作”的下限证据。
 */
export class EvidenceLedger {
  /**
   * 从本回合事件生成摘要。
   *
   * 2026-11-08 审计 P2：`callId -> name` 映射与 `tool_result` 配对原为本类手写第二份
   * （另三份在 `StepRunner` / `LongHorizonCoordinator` / `InterruptedToolCalls`，口径已漂移），
   * 现统一由 {@link ToolCallPairs} 索引；本方法只保留自己的语义——整段切片、`ok === true`
   * 才算成功、按**工具名**去重、孤儿结果不算成功证据但计入「有结果」。
   * @param events 本回合事件。
   * @returns 摘要。
   */
  public static summarize(events: readonly SessionEvent[]): EvidenceSummary {
    const pairs = ToolCallPairs.of(events);
    const successfulTools = pairs.successfulNames();
    const failedTools = pairs.nonSuccessCount();
    return {
      hasToolCalls: pairs.namedCallCount() > 0,
      hasSuccessfulTool: successfulTools.length > 0,
      hasToolResults: failedTools + successfulTools.length > 0,
      successfulTools,
      failedTools,
    };
  }

  /**
   * 本回合是否有“至少一条成功工具”的证据。
   *
   * 纯问答（无工具调用）返回 true（不惩罚没有工具的任务）；有工具调用但全部失败返回 false。
   * @param events 本回合事件。
   * @returns 可作为完成证据时为 true。
   */
  public static hasCompletionEvidence(events: readonly SessionEvent[]): boolean {
    const summary = EvidenceLedger.summarize(events);
    // 没有工具结果时无法判断（例如只记录调用的轻量 step runner）=> 不惩罚；
    // 有结果但全部失败 => 明确没有证据。
    return !summary.hasToolResults || summary.hasSuccessfulTool;
  }

  /**
   * 结论引用判定（R10/A2）：本回合「**文件写类**工具成功」+ 收尾文本「零引用」⇒ 判未通过。
   *
   * 触发面是文件写类（`MutationTargets.WRITE_TOOLS` 同源口径），不是写类安全口径：
   * `shell` / `run_code` / `remember` 成功但未必产出工作区文件，拿它们触发会把
   * 「跑一条命令后只答结论」的问答误判成假完成。
   *
   * 放在证据账本的理由：引用检查需要的正是本类已有的证据口径——本回合、`ok === true`、
   * 能配对到具名调用。另起一套配对/成功判定就是第二份手写（本仓明确收敛的那类缺陷）。
   * 判定本身在 {@link CitationChecker}（纯静态）；本方法只做事件切片 → 证据视图的投影。
   *
   * @param events 本回合事件（调用方传 `eventsSinceTurnStart()`，不把历史成功工具当新证据）。
   * @param finalText 本回合收尾文本。
   * @returns 引用判定：无文件写类成功 / 无文本 / 有引用都为 `ok`。
   */
  public static citationVerdictOf(
    events: readonly SessionEvent[],
    finalText: string | undefined,
    options: { readonly workspaceChanged?: boolean | undefined } = {},
  ): CitationVerdict {
    const pairs = ToolCallPairs.of(events);
    return CitationChecker.check({
      finalText,
      successes: EvidenceLedger.successesOf(pairs),
      ...(options.workspaceChanged !== undefined
        ? { workspaceChanged: options.workspaceChanged }
        : {}),
    });
  }

  /**
   * 把配对索引投影为「成功的具名工具结果」（名字 + 输出）。
   *
   * 与 {@link summarize} 的 `successfulTools` 同口径：孤儿成功结果（callId 缺失 / 从未带名字）
   * 不算证据；区别只在于这里保留输出文本，供引用检查核对结果 id。
   * @param pairs 配对索引。
   * @returns 成功结果视图（按结果事件顺序）。
   */
  private static successesOf(pairs: ToolCallPairs): readonly CitationSuccess[] {
    const successes: CitationSuccess[] = [];
    for (const result of pairs.results()) {
      if (!result.ok) {
        continue;
      }
      const toolName = pairs.nameOf(result.callId);
      if (toolName === undefined) {
        continue;
      }
      successes.push({ toolName, output: result.output });
    }
    return successes;
  }
}
