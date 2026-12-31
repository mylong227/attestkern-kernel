import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 只读已提交页。下次传回 nextSeq，不能用实时通知推进游标。 */
export interface AttestEventPage {
  readonly sessionId: string;
  readonly nextSeq: number;
  readonly hasMore: boolean;
  readonly events: readonly {
    readonly source: 'committed';
    readonly sessionId: string;
    readonly type: SessionEvent['type'];
    readonly seq: number;
    readonly text?: string;
  }[];
}
