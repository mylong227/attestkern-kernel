import type { AskQuestion } from './askQuestion.ts';
import type { AskAnswer } from './askAnswer.ts';
import type { AskContext } from './askContext.ts';

/**
 * @beta
 * 用户回答端口：一切"向人提问"能力的统一插口。
 */
export interface UserResponder {
  readonly name: string;
  /** 宿主恢复后摘除挂起提问；只接收已鉴权的最终答案。 */
  complete?(answers: readonly AskAnswer[], context: AskContext, resumeToken: string): Promise<void>;
  /**
   * 向用户提问并等待回答。
   * @param questions 待回答的问题列表（单选/多选/开放）。
   * @param context 提问上下文（会话 id 等；可缺省，缺省即「无归属」）。
   * @returns 与 questions 同序的回答数组。
   */
  ask(questions: readonly AskQuestion[], context?: AskContext): Promise<readonly AskAnswer[]>;

  /**
   * 取消某会话的挂起提问（可选通道）。
   *
   * 回合被用户取消时，`ask_user` 工具会与取消信号竞速并调用本方法清理挂起项；
   * 不实现也能工作（提问 promise 由竞速方放弃），但 UI 的「等待输入」状态会残留，
   * 且下一次同会话提问会触发「旧 pending 被覆盖」告警。
   * @param sessionId 会话 id。
   * @returns 确有挂起提问被取消时为 true。
   */
  cancelPending?(sessionId: string): boolean;
}
