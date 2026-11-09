import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';

/**
 * 工具上下文取消信号注入（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * Agent 构造的上下文只带 sessionId/workspaceRoot；取消信号在 StepRunnerDeps 上，
 * 两者在此汇合，使工具层拿到本会话取消令牌并下传子代。
 */
export class StepCancellation {
  private constructor() {}

  /**
   * 注入取消信号。
   * @param context 本步工具上下文。
   * @param signal 本步取消信号（缺省不注入）。
   * @returns 带信号的上下文；未注入或调用方已自带信号时原样返回。
   */
  public static withSignal(context: ToolContext, signal: AbortSignal | undefined): ToolContext {
    if (signal === undefined || context.signal !== undefined) return context;
    return { ...context, signal };
  }
}
