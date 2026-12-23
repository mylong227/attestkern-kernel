import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { RetrievalPort } from '../../contracts/ports/retrieval/retrievalPort.ts';
import type { AppendOnlyEventLog } from '../core/appendOnlyEventLog.ts';
import { SessionRecorder as CoreSessionRecorder } from '../core/sessionRecorder.ts';
import { eventFactory } from './eventFactory.ts';
import { hostLogger } from '../util/logger.ts';

/** 保留 /runtime 独立记录器的构造签名。Agent 路径直接使用宿主绑定。 */
export class SessionRecorder extends CoreSessionRecorder {
  public constructor(history: AppendOnlyEventLog, events: EventPort, sessionId: string, retrieval?: RetrievalPort) {
    super(history, events, sessionId, eventFactory, hostLogger, retrieval);
  }
}
