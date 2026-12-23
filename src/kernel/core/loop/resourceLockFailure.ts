import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';
import { LockError } from '../../../foundation/concurrency/lockError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { ToolErrorCode } from '../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';

import type { ResourceLockFailureCode } from './resourceLockFailure/resourceLockFailureCode.ts';
export type { ResourceLockFailureCode } from './resourceLockFailure/resourceLockFailureCode.ts';

/**
 * 资源域取锁失败的**归因分类器**（R4/p11-5 单一实现）。
 *
 * ## 为什么要单独成类
 *
 * `ToolResourceGate.acquire` 早就抛结构化 `LockError('timeout')`（机读码 + 可行动文案），但
 * 消费点 `StepToolExecutor.acquireResourceDomains` 把**任何** `LockError` 都渲染成
 * `resourceLockCancelled`（「资源域等待被取消」）——模型/运维据此理解为「用户按了停止」，
 * 而真实原因是「别的会话占着 browser 域 2 分钟」。归因错了，重试策略就会走偏（取消不该重试，
 * 超时应该稍后重试）。且分类码在渲染时被丢弃，下游只剩一句中文。
 *
 * 本类把「错误 → 机读码 → 文案」收成一处：码同时进日志字段与模型可见文本的标记段
 * （`[timeout]` / `[cancelled]` / `[failed]`），测试与审计都可断言，不靠匹配中文长句。
 *
 * 真取消（用户 Stop / 会话中止）在调用方更早的分支就被 `CancellationClassifier` 分流成
 * `CancelledError` 上抛，**不会**走到这里；`cancelled` 只兜底「信号未置位但锁报 aborted」的
 * 畸形状态。
 */
export class ResourceLockFailure {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 取失败分类。
   * @param error 取锁抛出的错误。
   * @returns 机读分类（非 LockError 一律 `failed`）。
   */
  public static codeOf(error: unknown): ResourceLockFailureCode {
    if (!(error instanceof LockError)) return 'failed';
    if (error.code === 'timeout') return 'timeout';
    return error.code === 'aborted' ? 'cancelled' : 'failed';
  }

  /**
   * 渲染模型可见的失败原因（含机读标记，文案模板走 `harness-texts` 单一来源）。
   * @param toolName 工具名（文案参数）。
   * @param error 取锁抛出的错误。
   * @returns 带 `[code]` 标记的失败原因。
   */
  public static textOf(toolName: string, error: unknown): string {
    const code = ResourceLockFailure.codeOf(error);
    const detail = `${`[${code}]`} ${ErrorMessage.of(error)}`;
    return code === 'cancelled'
      ? HarnessTexts.runtime('resourceLockCancelled', { tool: toolName, message: detail })
      : HarnessTexts.runtime('resourceLockFailed', { tool: toolName, error: detail });
  }

  /**
   * 落 `tool_result.errorCode` 的机读码（与文案标记同源，供 metrics/面板直接分类）。
   *
   * `timeout` 是值表里真实存在的语义码（R4/p03-3 之后才有机读生产者）；未知锁错误归
   * `execution-error`。真取消在调用方更早的分支已按 `CancelledError` 上抛，不会走到这里。
   * @param error 取锁抛出的错误。
   * @returns 工具失败机读码。
   */
  public static toolErrorCodeOf(error: unknown): ToolErrorCode {
    return ResourceLockFailure.codeOf(error) === 'timeout' ? 'timeout' : 'execution-error';
  }
}
