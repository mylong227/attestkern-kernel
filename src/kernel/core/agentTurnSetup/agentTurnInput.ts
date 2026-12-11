import type { FileAttachment, ImageContent } from "../../../contracts/ports/model/model.ts";
import type { ResumeCommand } from '../../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { AppendOnlyEventLog } from "../appendOnlyEventLog.ts";
import type { SessionRecorder } from "../sessionRecorder.ts";

/** 回合开场输入。 */
export interface AgentTurnInput {
  readonly mode: 'run' | 'resume' | 'fork';
  readonly prompt: string;
  readonly sessionId: string;
  readonly eventLog: AppendOnlyEventLog;
  readonly recorder: SessionRecorder;
  readonly images?: readonly ImageContent[] | undefined;
  readonly files?: readonly FileAttachment[] | undefined;
  /**
   * R1：本次恢复要落流的命令（resumeSuspended 注入；开场时逐条落 turn_resumed 审计锚）。
   * 缺省空 = 普通续跑（零行为变更）。
   */
  readonly resumes?: readonly ResumeCommand[] | undefined;
}
