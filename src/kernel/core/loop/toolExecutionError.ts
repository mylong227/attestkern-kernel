import { TOOL_ERROR_CODE } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolErrorCode } from '../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';

/**
 * 工具执行护栏的**带码失败**（R4/p03-3）。
 *
 * 为什么需要：宪法第 6 条要求问题码机读，而 `tool_timeout` / 工具抛异常此前只有中文文案
 * （`timeout`、`execution-error` 两个值在值表里零生产者，读者却以为 6 类全覆盖）。护栏在
 * 抛出点就带上机读码，执行器照原样落到 `tool_result.errorCode`，下游不必再匹配文案。
 *
 * 语义边界：只用于**真实执行失败**（看门狗到点 / 工具端口抛错）。取消（用户 Stop / 会话
 * 中止）不是失败，仍走 `CancelledError` 原样穿透。
 */
export class ToolExecutionError extends Error {
  /** 看门狗到点（子进程没有正常退出码 ⇒ 不填 `exitCode`，属真实失败）。 */
  public static readonly TIMEOUT_CODE: ToolErrorCode = TOOL_ERROR_CODE.timeout;

  /** 工具端口抛出的异常（进程起不来 / 内部错误 / 校验失败）。 */
  public static readonly EXECUTION_ERROR_CODE: ToolErrorCode = TOOL_ERROR_CODE.executionError;

  /**
   * @param message 人读原因（模型可见，沿用既有文案，不改语义）。
   * @param errorCode 机读失败码（值表成员）。
   */
  public constructor(
    message: string,
    public readonly errorCode: ToolErrorCode,
  ) {
    super(message);
    this.name = 'ToolExecutionError';
  }

  /**
   * 看门狗超时。
   * @param message 人读超时文案。
   * @returns 带 `timeout` 码的失败。
   */
  public static timeout(message: string): ToolExecutionError {
    return new ToolExecutionError(message, ToolExecutionError.TIMEOUT_CODE);
  }

  /**
   * 取异常的机读码（未分类异常按 `execution-error` 兜底 = fail-closed，不静默当成功）。
   *
   * 只做**分类**，不替换异常对象：非带码异常原样向上穿透（身份/堆栈/自定义字段不变），
   * 执行器在记录点调用本方法取码。
   * @param error 捕获的异常。
   * @returns 机读失败码。
   */
  public static codeOf(error: unknown): ToolErrorCode {
    return error instanceof ToolExecutionError
      ? error.errorCode
      : ToolExecutionError.EXECUTION_ERROR_CODE;
  }

  /**
   * 是否带码失败。
   * @param error 捕获的异常。
   * @returns 是 ToolExecutionError 时为 true。
   */
  public static is(error: unknown): error is ToolExecutionError {
    return error instanceof ToolExecutionError;
  }
}
