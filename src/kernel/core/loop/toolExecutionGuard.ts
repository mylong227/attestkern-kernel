import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';
import { CancelledError } from './cancelledError.ts';
import { StepCancellation } from './stepCancellation.ts';
import { ToolExecutionError } from './toolExecutionError.ts';
import { log } from '../../util/logger.ts';
import { HarnessTexts } from '../../util/harnessTexts/harnessTexts.ts';

/** 工具执行护栏：只读瞬态重试、看门狗墙钟（到点 abort 调用）、取消竞速。 */
export class ToolExecutionGuard {
  /** 可安全重试的只读工具；写类/shell 一律一次到位（重试等于给双写开后门）。 */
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
   * 执行工具；只读工具遇瞬态错误重试一次。每次调用带调用级 abort：看门狗到点先取消工具。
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
        // 每次执行一个调用级 abort 控制器：看门狗到点先 abort 工具，再放弃等待——
        // 否则超时的 shell/写类工具仍在后台跑，模型看到失败会重试（双执行）。
        const controller = new AbortController();
        const signal = context.signal === undefined
          ? controller.signal
          : AbortSignal.any([context.signal, controller.signal]);
        return await ToolExecutionGuard.raceDeadline(
          ToolExecutionGuard.raceAbort(
            this.tools.execute(call, StepCancellation.withSignal(context, signal)),
            signal,
          ),
          this.watchdogMs(),
          call.name,
          call.id,
          () => controller.abort(new Error('watchdog')),
        );
      } catch (error) {
        if (ToolExecutionGuard.isCancellation(error)) throw error;
        lastError = error;
        if (attempt >= attempts || !ToolExecutionGuard.isTransient(error)) {
          // R4/p03-3：真实执行失败必须可机读。看门狗超时在抛出点已带 `timeout` 码
          // （{@link ToolExecutionError}）；其余异常**原样上抛**（身份/堆栈/自定义字段不变），
          // 由执行器用 `ToolExecutionError.codeOf` 归为 `execution-error`。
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
   * 工具执行与看门狗竞速：deadline 先到即放弃等待，并在 reject 后 abort 工具。
   * @param raced 已与取消信号竞速的工具执行（含清理函数）。
   * @param timeoutMs 看门狗毫秒（0 = 关闭）。
   * @param toolName 工具名（错误消息与日志用）。
   * @param callId 调用 id（日志用）。
   * @param onDeadline 到点后的取消动作（abort 调用级控制器）。
   * @returns 工具结果；超时时抛 Error。
   */
  private static raceDeadline<T>(
    raced: { readonly promise: Promise<T>; readonly dispose: () => void },
    timeoutMs: number,
    toolName: string,
    callId: string,
    onDeadline?: () => void,
  ): Promise<T> {
    if (timeoutMs <= 0) return raced.promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        log.warn('tool.watchdog.deadline', { tool: toolName, callId, timeoutMs });
        // R4/p03-3：看门狗超时是「真实失败」但**没有正常退出码**，必须带 `timeout` 机读码
        // 落到 tool_result.errorCode；文案仍走 HarnessTexts（模型可见原因不变）。
        reject(
          ToolExecutionError.timeout(
            HarnessTexts.runtime('watchdogTimeout', {
              tool: toolName,
              seconds: String(Math.round(timeoutMs / 1000)),
            }),
          ),
        );
        // 先让 deadline 赢得竞速，再 abort 工具：反过来 abort 监听器会先以
        // CancelledError 结束竞速，把「看门狗超时」伪装成「用户取消」。
        onDeadline?.();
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
   */  private static raceAbort<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
  ): { readonly promise: Promise<T>; readonly dispose: () => void } {
    // 无信号：只做透传（调用方未要求取消传播）。
    if (signal === undefined) {
      return { promise, dispose: () => undefined };
    }
    // 预取消：signal 已 abort 时 addEventListener 不会再触发，必须立即拒绝。
    if (signal.aborted) {
      return {
        promise: Promise.reject(new CancelledError(CancelledError.reasonOf(signal))),
        dispose: () => undefined,
      };
    }
    // 初始值只是占位：promise executor 同步重写为真正的 reject，占位调用不可达。
    /* v8 ignore next 1 */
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
   * 是否取消异常（统一委托 `CancelledError.is`，与 `ToolScheduler` 同一实现）。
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
