import type { ToolContext } from '../../../contracts/ports/tool/tool.ts';
import { CancelledError } from './cancelledError.ts';

/**
 * 工具上下文取消信号注入 + 取消断言（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * Agent 构造的上下文只带 sessionId/workspaceRoot；取消信号在 StepRunnerDeps 上，
 * 两者在此汇合，使工具层拿到本会话取消令牌并下传子代。
 */
export class StepCancellation {
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 注入取消信号（**传入信号优先**）。
   *
   * 调用方信号只是「基础信号」；看门狗需要在其上叠加调用级控制器（`AbortSignal.any`），
   * 若此处因「上下文已有信号」而原样返回，叠加信号会被丢弃——看门狗到点 abort 空转，
   * 工具继续在后台执行。因此提供信号时必定覆盖。
   * @param context 本步工具上下文。
   * @param signal 生效信号（缺省时保留上下文原信号）。
   * @returns 带信号的新上下文（信号相同则原样返回，避免无谓拷贝）。
   */
  public static withSignal(context: ToolContext, signal: AbortSignal | undefined): ToolContext {
    if (signal === undefined || context.signal === signal) return context;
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
