import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** Validates stored events without interpreting their domain payloads. */
export class SessionEventValidator {
  private static readonly shape = Shape.objectOf({
    id: Shape.isString,
    sessionId: Shape.isString,
    timestamp: Shape.isString,
    type: Shape.literal(
      'user', 'assistant', 'reasoning', 'tool_call', 'tool_result', 'system', 'todo',
      'plan', 'question', 'turn_diff', 'model', 'rollback', 'session_meta', 'audit', 'calibration_units',
      'turn_interrupted', 'turn_resumed', 'effect',
    ),
    seq: Shape.optional(Shape.isNonNegativeInt),
  });

  public static isEvent(value: unknown): value is SessionEvent {
    return SessionEventValidator.shape(value) && 'payload' in value &&
      (value.seq === undefined || Number.isSafeInteger(value.seq));
  }

  public static assertSequence(events: readonly SessionEvent[]): void {
    const ids = new Set<string>();
    const sequences = new Map<string, number>();
    for (const event of events) {
      if (ids.has(event.id)) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '会话存档含重复事件标识');
      ids.add(event.id);
      if (event.seq === undefined) continue;
      const previous = sequences.get(event.sessionId);
      if (previous !== undefined && event.seq !== previous + 1) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '会话存档事件序号不连续');
      }
      sequences.set(event.sessionId, event.seq);
    }
  }
}
