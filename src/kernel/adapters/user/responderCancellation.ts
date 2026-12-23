import type { AskAnswer } from '../../../contracts/ports/runtime/userResponder/askAnswer.ts';
import type { AskQuestion } from '../../../contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../../contracts/ports/runtime/userResponder/userResponder.ts';
import { CancelledError } from '../../../foundation/cancelledError.ts';
import type { ResponderWaitOptions } from "./responderCancellation/responderWaitOptions.ts";
export type { ResponderWaitOptions } from "./responderCancellation/responderWaitOptions.ts";

/**
 * 用户回答端口的取消竞速（单一实现）。
 *
 * `ask_user` 与 `plan_present` 都必须满足同一条契约：**用户按停止后，等待立即结束**，
 * 且挂起项被清理，否则会话锁不释放、UI 一直显示「等待输入」（2026-11-06 压测复现）。
 * 旧实现只有 `ask_user` 做了竞速，`plan_present` 裸 `await`——等审批时 Stop 无效。
 *
 * 本类把这段横切逻辑收成一处；两个工具只调用，不各写一份。
 */
export class ResponderCancellation {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next 2 */
  // 私有构造器：纯静态类，实例化路径刻意不可达。
  private constructor() {}

  /**
   * 等待回答并与取消信号竞速。
   *
   * @param responder 用户回答端口。
   * @param questions 已校验的问题。
   * @param options 会话 id 与可选取消信号。
   * @returns 回答数组；取消先到时抛 {@link CancelledError}。
   */
  public static async ask(
    responder: UserResponder,
    questions: readonly AskQuestion[],
    options: ResponderWaitOptions,
  ): Promise<readonly AskAnswer[]> {
    const pending = responder.ask(questions, { sessionId: options.sessionId });
    const signal = options.signal;
    if (signal === undefined) return pending;
    if (signal.aborted) {
      responder.cancelPending?.(options.sessionId);
      void pending.catch(() => undefined);
      throw new CancelledError(CancelledError.reasonOf(signal));
    }
    return await new Promise<readonly AskAnswer[]>((resolve, reject) => {
      const onAbort = (): void => {
        responder.cancelPending?.(options.sessionId);
        reject(new CancelledError(CancelledError.reasonOf(signal)));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pending.then(
        (answers) => {
          signal.removeEventListener('abort', onAbort);
          resolve(answers);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }
}
