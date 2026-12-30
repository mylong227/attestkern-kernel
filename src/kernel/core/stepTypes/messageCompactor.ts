import type { CompactionState } from '../../../contracts/ports/context/compactionState.ts';
import type { RequestOverhead } from '../../../contracts/ports/context/contextCompactor/requestOverhead.ts';
import type { ModelMessage } from '../../../contracts/ports/model/model.ts';
import type { TokenEstimator } from '../../../foundation/tokenEstimator.ts';

/** 投影器只关心压缩后的消息与可写回的游标。 */
export interface MessageCompactor {
  estimatorOf?(): TokenEstimator;
  compact(messages: readonly ModelMessage[], state?: CompactionState, overhead?: RequestOverhead,
    force?: boolean, sessionId?: string): Promise<{
      readonly messages: readonly ModelMessage[];
      readonly compacted: boolean;
      readonly state?: CompactionState;
      readonly summary?: string;
    }>;
}
