import type { TestRunOutcome } from './testRunOutcome.ts';

/** 仅由受信宿主注入的独立测试计数通道。运行前绑定，不接收合并日志或原始命令。 */
export interface VerificationReporter {
  /** 每次授权派发独立关联。无法确认本次运行完整、独占和已结束时返回 undefined。 */
  begin(request: {
    readonly attemptId: string;
    readonly sessionId: string;
    readonly workspaceRoot: string;
    readonly commandId: string;
  }): {
    read(): TestRunOutcome['confirmedTests'];
    close(): void;
  } | undefined;
}
