import { WriteOwnership } from '../../../foundation/writeOwnership.ts';
import { basename } from 'node:path';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { AttachmentContentAddress } from '../../util/api/identifiers.ts';

/** Validates stored events without interpreting their domain payloads. */
export class SessionEventValidator {
  private static readonly shape = Shape.objectOf({
    id: Shape.isString,
    sessionId: Shape.isString,
    timestamp: Shape.isString,
    type: Shape.literal(
      'user', 'assistant', 'reasoning', 'tool_call', 'tool_result', 'system', 'todo',
      'plan', 'question', 'turn_diff', 'turn_verification', 'model', 'rollback', 'session_meta', 'audit', 'calibration_units',
      'turn_interrupted', 'turn_resumed', 'effect',
    ),
    seq: Shape.optional(Shape.isNonNegativeInt),
  });

  private static readonly verification = Shape.objectOf({
    schemaVersion: Shape.literal(1),
    turnId: Shape.optional(Shape.matching(/^.{1,512}$/u)),
    phase: Shape.optional(Shape.literal('returned', 'interrupted', 'exception')),
    changes: Shape.optional(Shape.nullable(WriteOwnership.valid)),
    verification: Shape.optional(Shape.nullable(Shape.objectOf({
      schemaVersion: Shape.literal(1), state: Shape.literal('passed', 'inconclusive', 'failed', 'stale', 'not-run', 'cancelled'),
      reason: Shape.isString, remainingRuns: Shape.optional(Shape.isNonNegativeInt),
      attemptId: Shape.optional(Shape.isString), planId: Shape.optional(Shape.isString),
    }))),
  });

  public static isEvent(value: unknown): value is SessionEvent {
    return SessionEventValidator.shape(value) && 'payload' in value &&
      (value.type !== 'turn_verification' || SessionEventValidator.verification(value.payload)) &&
      (value.seq === undefined || Number.isSafeInteger(value.seq));
  }

  /** 异步落盘可以落后于内存，但持久历史和回滚目标必须都属于当前分支。 */
  public static prefixRelation(
    persisted: readonly SessionEvent[], target: readonly SessionEvent[], live?: readonly SessionEvent[],
  ): 'ahead' | 'prefix' | 'diverged' {
    const current = live ?? persisted;
    if (live && !this.isPrefix(live, persisted)) return 'diverged';
    if (target.length > current.length) return 'ahead';
    return this.isPrefix(current, target) ? 'prefix' : 'diverged';
  }

  private static isPrefix(current: readonly SessionEvent[], prefix: readonly SessionEvent[]): boolean {
    if (prefix.length > current.length) return false;
    for (const [index, event] of prefix.entries()) {
      const other = current[index];
      if (!this.isEvent(other) || !this.isEvent(event)
        || this.canonicalEvent(other) !== this.canonicalEvent(event)) return false;
    }
    return true;
  }

  /** 预览不能调用可能外置附件的 persistedView；只比较可核实的内容地址和完整元数据。 */
  private static canonicalEvent(event: SessionEvent): string {
    const { payload } = event;
    if (!Shape.isObject(payload) || !Shape.isArray(payload['files'])) return Jcs.serialize(event);
    const files = payload['files'].map(file => {
      if (!Shape.isObject(file) || !Shape.isString(file['name']) || !Shape.isString(file['mediaType'])) {
        return [file];
      }
      const { data, path, ...attributes } = file;
      if (typeof path === 'string' && data === undefined) {
        const digest = AttachmentContentAddress.digestFromName(basename(path));
        if (digest) return [attributes, digest];
      }
      if (typeof data === 'string' && path === undefined) {
        const bytes = Buffer.from(data, 'base64');
        if (bytes.toString('base64') === data) return [attributes, AttachmentContentAddress.digestOf(bytes)];
      }
      return [file];
    });
    return Jcs.serialize({ ...event, payload: { ...payload, files } });
  }

  /** 校验将要写入的实际 JSON 表示，防止序列化丢失必填字段。旧前缀不重复编码。 */
  public static encodeAppend(prefix: readonly SessionEvent[], tail: readonly SessionEvent[]): readonly string[] {
    try {
      const lines = tail.map(event => JSON.stringify(event));
      this.assertAppend(prefix, lines.map(line => JSON.parse(line)));
      return lines;
    } catch (cause) {
      if (cause instanceof AttestError) throw cause;
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '追加的会话事件无法序列化', { cause });
    }
  }

  /** 新事件必须能重读，序号和唯一标识同时覆盖跨批次与批次内的冲突。 */
  public static assertAppend(prefix: readonly SessionEvent[], tail: readonly unknown[]): void {
    if (!tail.every(this.isEvent) || tail.some(event => event.payload === undefined)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '追加的会话事件结构无效');
    }
    this.assertSequence([...prefix, ...tail], ErrorCode.INVALID_ARGUMENT);
  }

  public static assertSequence(
    events: readonly SessionEvent[],
    code: typeof ErrorCode.STORAGE_CORRUPT | typeof ErrorCode.INVALID_ARGUMENT = ErrorCode.STORAGE_CORRUPT,
  ): void {
    const ids = new Set<string>();
    const sequences = new Map<string, number>();
    for (const event of events) {
      if (ids.has(event.id)) throw new AttestError(code, '会话存档含重复事件标识');
      ids.add(event.id);
      if (event.seq === undefined) continue;
      const previous = sequences.get(event.sessionId);
      if (previous !== undefined && event.seq !== previous + 1) {
        throw new AttestError(code, '会话存档事件序号不连续');
      }
      sequences.set(event.sessionId, event.seq);
    }
  }
}
