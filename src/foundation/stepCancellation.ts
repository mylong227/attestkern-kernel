/**
 * 阶段3步骤3.4-c1：会话取消信号簿记实现归位 foundation（纯算法，零 I/O/env）。
 * 旧 kernel 路径降薄 facade 维持公开 API，声明周期内逐步退役（阶段5）。实现见 src/foundation/。
 */
import type { ToolContext } from '../contracts/ports/tool/tool/toolContext.ts';
import { CancelledError } from './cancelledError.ts';

/** 会话取消信号注入、边界断言与异步等待竞速的统一入口。 */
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

  /** 在工具、写入和回合边界拒绝已取消信号，防止取消后再启动副作用。 */
  public static throwIfCancelled(signal: AbortSignal | undefined): void {
    if (signal === undefined || !signal.aborted) return;
    throw new CancelledError(CancelledError.reasonOf(signal));
  }

  /** 等待异步结果，取消优先；即使底层忽略信号也释放等待并清理监听。 */
  public static async wait<T>(pending: Promise<T>, signal?: AbortSignal, error?: () => Error): Promise<T> {
    if (signal === undefined) return pending;
    const cancelled = (): Error => error?.() ?? new CancelledError(CancelledError.reasonOf(signal));
    if (signal.aborted) {
      void pending.catch(() => undefined);
      throw cancelled();
    }
    let abort = (): void => {};
    try {
      const result = await Promise.race([pending, new Promise<never>((_resolve, reject) => {
        abort = () => reject(cancelled());
        signal.addEventListener('abort', abort, { once: true });
      })]);
      if (signal.aborted) throw cancelled();
      return result;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
}
