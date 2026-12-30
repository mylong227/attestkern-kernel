import { Shape } from '../../../../foundation/shape/shape.ts';
import type { EffectEntry } from './effectEntry.ts';
import { EffectJournalError } from './effectJournalError.ts';

/** 旧日志和带参数摘要的意图共用的 JSONL 读写边界。 */
export class EffectEntryCodec {
  /** 按写入上限截断，避开半截 UTF-16 代理对，保留截断标识。 */
  public static boundedDetail(detail: string, limit: number): string {
    if (detail.length <= limit) return detail;
    const head = detail.slice(0, limit);
    const safe = /[\uD800-\uDBFF]$/u.test(head) ? head.slice(0, -1) : head;
    const dropped = detail.length - safe.length;
    return `${safe}…[effect-journal:truncated ${String(dropped)} chars]`;
  }

  /** 效果条目形状（外部 JSON 必须先过守卫再进入内存表）。 */
  public static readonly intent = Shape.objectOf({
    kind: Shape.literal('intent'),
    effectId: Shape.matching(/\S/u),
    sessionId: Shape.matching(/\S/u),
    toolCallId: Shape.matching(/\S/u),
    toolName: Shape.matching(/\S/u),
    effectClass: Shape.literal('pure', 'idempotent', 'at_most_once', 'compensable'),
    idempotencyKey: Shape.optional(Shape.matching(/\S/u)),
    argumentDigest: Shape.optional(Shape.matching(/^[a-f0-9]{64}$/u)),
    at: Shape.matching(/\S/u),
  });
  private static readonly RESULT_SHAPE = Shape.objectOf({
    kind: Shape.literal('result'),
    effectId: Shape.matching(/\S/u),
    ok: Shape.isBoolean,
    at: Shape.matching(/\S/u),
    detail: Shape.optional(Shape.isString),
  });

  /** 解析并校验单行效果日志。 */
  public static parseEntry(line: string, path: string): EffectEntry {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new EffectJournalError(`malformed effect journal line in ${path}`);
    }
    if (Shape.isObject(parsed) && typeof parsed['kind'] === 'string' &&
        parsed['kind'] !== 'intent' && parsed['kind'] !== 'result') {
      throw new EffectJournalError(`unknown effect entry kind in ${path}`);
    }
    if (EffectEntryCodec.intent(parsed)) return parsed as EffectEntry;
    if (EffectEntryCodec.RESULT_SHAPE(parsed)) return parsed as EffectEntry;
    throw new EffectJournalError(`invalid effect journal entry in ${path}`);
  }
}
