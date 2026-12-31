import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { SecretRedactor } from '../../foundation/secretRedactor.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { AttestEventPage } from './attestKernelTypes/attestEventPage.ts';

/** 事件只取安全展示字段。无编号的历史没有可供重连使用的游标。 */
export class TaskHistory {
  private static readonly PAGE_SIZE = 128;

  public static summary({ sessionId, type, payload }: SessionEvent) {
    const content = type === 'assistant' && Shape.isObject(payload) ? payload['content'] : undefined;
    return { type, sessionId, ...(typeof content === 'string' && { text: SecretRedactor.redactText(content) }) };
  }

  public static cursor(value: unknown) {
    if (!Shape.isObject(value) || !Object.hasOwn(value, 'afterSeq')
      || Object.keys(value).some(key => key !== 'afterSeq' && key !== 'limit')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '重连需要 afterSeq');
    }
    const { afterSeq, limit = TaskHistory.PAGE_SIZE } = value;
    if (typeof afterSeq !== 'number' || !Number.isSafeInteger(afterSeq) || afterSeq < 0
      || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > TaskHistory.PAGE_SIZE) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '重连游标或分页大小无效');
    }
    return { afterSeq, limit };
  }

  public static page(sessionId: string, history: readonly SessionEvent[], cursor: ReturnType<typeof TaskHistory.cursor>): AttestEventPage {
    if (!history.length) throw new AttestError(ErrorCode.NOT_FOUND, '没有已提交的会话记录');
    const events: AttestEventPage['events'][number][] = [];
    let previous = 0;
    let hasMore = false;
    for (const event of history) {
      const seq = event.seq;
      if (event.sessionId !== sessionId || (seq !== undefined && (!Number.isSafeInteger(seq) || seq <= previous))) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '会话归属或事件序号异常');
      }
      if (seq === undefined) continue;
      previous = seq;
      if (seq <= cursor.afterSeq) continue;
      if (events.length >= cursor.limit) hasMore = true;
      else events.push(Object.freeze({ ...TaskHistory.summary(event), source: 'committed', seq }));
    }
    return Object.freeze({ sessionId, events: Object.freeze(events), nextSeq: events.at(-1)?.seq ?? cursor.afterSeq, hasMore });
  }
}
