import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';
import { CancelledError } from './cancelledError.ts';

/**
 * 工具上下文取消信号注入 + 取消断言（从 `StepToolExecutor` 抽出，控制类行数预算）。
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

  /**
   * 取消断言（工具/回合边界共用，单一实现）。
   *
   * 为什么需要（2026-11-11 审计 P2）：取消原先只在「竞速」层生效——`tools.execute()` 已经
   * 被调用了才检查 signal，于是等待审批/取锁期间按下的 Stop 仍会把工具真正启动（内存写入、
   * 外部调用），而暂存事件随后被清掉 ⇒ 副作用发生却无审计痕迹。
   * 边界处先断言一次，把取消变成结构化 `CancelledError` 向上穿透。
   * @param signal 取消信号（缺省视为未提供）。
   * @returns 无返回值；未取消时静默返回。
   * @throws CancelledError signal 已取消时。
   */
  public static throwIfCancelled(signal: AbortSignal | undefined): void {
    if (signal === undefined || !signal.aborted) return;
    throw new CancelledError(CancelledError.reasonOf(signal));
  }
}
