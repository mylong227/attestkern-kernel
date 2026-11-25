import type { FileAttachment,ImageContent } from "../../../contracts/ports/model/model.ts";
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
}
