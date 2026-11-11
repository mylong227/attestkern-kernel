import type { ToolCall, ToolContext, ToolPort, ToolResult } from '../../../contracts/ports/tool/tool.ts';
import { TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';
import { CancelledError } from './cancelledError.ts';
import { StepCancellation } from './stepCancellation.ts';
import { log } from '../../util/logger.ts';
import { HarnessTexts } from '../../util/harnessTexts.ts';

/**
 * 工具执行护栏：只读工具瞬态重试、看门狗墙钟、取消竞速。
 *
 * 从 `StepToolExecutor` 抽出的执行面：执行器只保留「门禁 → 钩子 → 执行 → 记录」的编排，
 * 本类负责「这次执行最多等多久、失败要不要重试、取消如何立即穿透」。
 */
export class ToolExecutionGuard {
  /**
   * 可安全重试的**只读**工具。
   *
   * 写类/shell/编排入口一律一次到位——把有副作用的调用重试一次，等于给双写开后门。
   */
  private static readonly RETRYABLE_TOOLS: ReadonlySet<string> = new Set([
    TOOL_NAMES.readFile,
    TOOL_NAMES.listDir,
    TOOL_NAMES.glob,
    TOOL_NAMES.grep,
    TOOL_NAMES.webFetch,
    TOOL_NAMES.webSearch,
    TOOL_NAMES.memorySearch,
    TOOL_NAMES.recall,
  ]);

  /** 看门狗缺省毫秒（10 分钟；0 = 显式关闭）。 */
  private static readonly DEFAULT_TIMEOUT_MS = 600_000;

  /** 工具端口。 */
  private readonly tools: ToolPort;
  /** 看门狗毫秒（显式配置优先，含 0=关闭）。 */
  private readonly timeoutMs: number | undefined;

  /**
   * @param tools 工具端口。
   * @param timeoutMs 看门狗毫秒（缺省 10 分钟；0 = 关闭）。
   */
  public constructor(tools: ToolPort, timeoutMs?: number | undefined) {
    this.tools = tools;
    this.timeoutMs = timeoutMs;
  }

  /**
   * 执行工具；只读工具遇到瞬态网络/进程错误时重试一次。
   * @param call 工具调用。
   * @param context 工具上下文（取消信号）。
   * @returns 工具结果（首次成功即返回）。
   */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const attempts = ToolExecutionGuard.RETRYABLE_TOOLS.has(call.name) ? 2 : 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      // 2026-11-11 审计 P2：取消已在排队时**不得再启动**工具。竞速只能让「等待」立刻结束，
      // 副作用早已开始（旧实现先调 tools.execute 再检查 signal）。重试间隙同样要复查。
      StepCancellation.throwIfCancelled(context.signal);
      try {
        // 看门狗（外层）× 取消竞速（内层）——取消仍即时穿透，挂死工具有墙钟上界。
        // 竞速对象带 dispose：看门狗先到时也要摘掉挂在会话信号上的 abort 监听器
        // （2026-11-10 审计：旧实现只在工具 promise 落定时移除，挂死工具会永久泄漏监听器）。
        return await ToolExecutionGuard.raceDeadline(
          ToolExecutionGuard.raceAbort(this.tools.execute(call, context), context.signal),
          this.watchdogMs(),
          call.name,
          call.id,
        );
      } catch (error) {
        if (ToolExecutionGuard.isCancellation(error)) throw error;
        lastError = error;
        if (attempt >= attempts || !ToolExecutionGuard.isTransient(error)) {
          throw error;
        }
        log.warn('tool.retry.transient', { tool: call.name, callId: call.id, attempt });
      }
    }
    throw lastError;
  }

  /** 看门狗毫秒：显式配置优先（含 0=关闭），缺省 10 分钟。 */
  private watchdogMs(): number {
    return this.timeoutMs ?? ToolExecutionGuard.DEFAULT_TIMEOUT_MS;
  }

  /**
   * 工具执行与看门狗竞速：deadline 先到即放弃等待。
   * @param raced 已与取消信号竞速的工具执行（含清理函数）。
   * @param timeoutMs 看门狗毫秒（0 = 关闭）。
   * @param toolName 工具名（错误消息与日志用）。
   * @param callId 调用 id（日志用）。
   * @returns 工具结果；超时时抛 Error。
   */
  private static raceDeadline<T>(
    raced: { readonly promise: Promise<T>; readonly dispose: () => void },
    timeoutMs: number,
    toolName: string,
    callId: string,
  ): Promise<T> {
    if (timeoutMs <= 0) return raced.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        log.warn('tool.watchdog.deadline', { tool: toolName, callId, timeoutMs });
        reject(
          new Error(
            HarnessTexts.runtime('watchdogTimeout', {
              tool: toolName,
              seconds: String(Math.round(timeoutMs / 1000)),
            }),
          ),
        );
      }, timeoutMs);
    });
    void raced.promise.catch(() => undefined);
    return Promise.race([raced.promise, deadline]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      // 无论谁先到都摘监听器：超时分支下工具 promise 可能永不落定。
      raced.dispose();
    });
  }

  /**
   * 工具执行与取消信号竞速：先到者胜。
   * @param promise 工具执行 promise。
   * @param signal 会话取消信号（可能 undefined）。
   * @returns 竞速 promise + 幂等清理函数（摘 abort 监听器）。
   */
  private static raceAbort<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
  ): { readonly promise: Promise<T>; readonly dispose: () => void } {
    if (signal === undefined) {
      return { promise, dispose: () => undefined };
    }
    if (signal.aborted) {
      void promise.catch(() => undefined);
      return {
        promise: Promise.reject(new CancelledError(CancelledError.reasonOf(signal))),
        dispose: () => undefined,
      };
    }
    let reject: (reason: Error) => void = () => undefined;
    const onAbort = (): void => {
      reject(new CancelledError(CancelledError.reasonOf(signal)));
    };
    const raced = new Promise<T>((resolve, rejectPromise) => {
      reject = rejectPromise;
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          rejectPromise(error);
        },
      );
    });
    signal.addEventListener('abort', onAbort, { once: true });
    return {
      promise: raced,
      dispose: () => {
        signal.removeEventListener('abort', onAbort);
      },
    };
  }

  /**
   * 是否取消异常（本仓 CancelledError 或同形跨包错误）。
   *
   * 2026-11-08 审计 P2：本判定曾与 `ToolScheduler` 的私有副本逐字重复，现统一委托
   * {@link CancelledError.is}（唯一实现）；方法签名保留，`StepToolExecutor` 三处调用点零改动。
   * @param error 捕获的异常。
   * @returns 取消为 true。
   */
  public static isCancellation(error: unknown): boolean {
    return CancelledError.is(error);
  }

  /**
   * 是否瞬态错误（只用于只读工具的单次重试判据）。
   * @param error 捕获的异常。
   * @returns 命中网络/限流类错误码或消息时为 true。
   */
  private static isTransient(error: unknown): boolean {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|timed? ?out|HTTP (?:429|502|503|504)/iu.test(
      message,
    );
  }
}
