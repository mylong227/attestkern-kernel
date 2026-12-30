import { Shape } from './shape/shape.ts';
import { createHash } from 'node:crypto';
import { Jcs } from './jcs.ts';

/** 可进入清单和审计的策略来源白名单。只保留稳定的发布身份。 */
export class PolicyOrigin {
  private static readonly label = Shape.matching(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u);
  private static readonly publication = Shape.objectOf({
    id: PolicyOrigin.label,
    version: PolicyOrigin.label,
    source: Shape.literal('host', 'verified-bundle'),
    contentHash: Shape.matching(/^[a-f0-9]{64}$/u),
    expiresAt: Shape.isInteger,
  });
  private static readonly rules = Shape.arrayOf(Shape.objectOf({
    ruleId: Shape.isString, ruleVersion: Shape.isString, digest: Shape.matching(/^[a-f0-9]{64}$/u),
  }));

  /** 离线审计与恢复共享来源核对。缺失旧字段保留未知，损坏的关联不能回落为本地。 */
  public static ofSnapshot(snapshot: unknown) {
    if (!Shape.isObject(snapshot) || snapshot.schemaVersion !== 1 || !this.rules(snapshot.rules)
        || snapshot.snapshotHash !== this.digest(snapshot.rules)) return undefined;
    const matches = snapshot.rules.filter(rule => rule.ruleId === 'policy_origin');
    if (matches.length === 0 && snapshot.origin === undefined) return 'unknown' as const;
    const origin = this.normalized(snapshot.origin);
    return origin && matches.length === 1 && matches[0]!.ruleVersion === '1'
      && matches[0]!.digest === this.digest(origin) ? origin : undefined;
  }

  public static digest(value: unknown): string {
    return createHash('sha256').update(Jcs.serialize(value), 'utf8').digest('hex');
  }

  public static normalized(input: unknown) {
    if (!Shape.isObject(input)) return undefined;
    const keys = Object.keys(input).sort().join(',');
    if (keys === 'source' && input.source === 'local') return Object.freeze({ source: 'local' as const });
    if (keys !== 'contentHash,expiresAt,id,source,version' || !PolicyOrigin.publication(input)) return undefined;
    const { id, version, source, contentHash, expiresAt } = input;
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return undefined;
    return Object.freeze({ id, version, source, contentHash, expiresAt });
  }
}
