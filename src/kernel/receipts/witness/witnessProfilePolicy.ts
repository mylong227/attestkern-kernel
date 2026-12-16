import type { ReceiptTrustTier } from '../../../contracts/ports/receipts/receiptTrustTier.ts';
import type { WitnessProfile } from '../../../contracts/ports/receipts/witnessProfile.ts';
import type { WitnessProfileProblemCode } from '../../../contracts/ports/receipts/witnessProfileProblemCode.ts';
import type { WitnessProfileRequest } from '../../../contracts/ports/receipts/witnessProfileRequest.ts';
import type { WitnessProfileVerdict } from '../../../contracts/ports/receipts/witnessProfileVerdict.ts';

const TIERS: readonly ReceiptTrustTier[] = ['self-consistent', 'anchored', 'witnessed'];
const TIER_INDEX: ReadonlyMap<string, number> = new Map(TIERS.map((tier, index) => [tier, index]));

/**
 * 默认见证策略档（B+ 方案 P2，触发条件 P0-A 已完成）。
 *
 * 叠加在 {@link WitnessQuorumVerifier} 之上：quorum 复核给出 candidate 档，本策略按 profile
 * 与「是否存在独立于见证者的外部时间锚」再封顶一次。铁律——**档位只降不升、绝不伪造**：
 *  - quorum 不安全（2k−n>f 不成立）时，witnessed 不可信，封顶为 anchored；
 *  - strict（默认）：缺外部时间锚时，witnessed 封顶为 anchored——见证只保证不一致可检测，
 *    没有独立时间源就不能宣称多方见证的可信档；
 *  - balanced：允许在缺外部锚时保留 witnessed，但必须显式标注
 *    `BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR`，供消费方自行决定是否降级。
 *
 * fail-closed：非法 candidate / profile 一律归一为最保守值，不抛裸异常。
 */
export class WitnessProfilePolicy {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next */
  private constructor() {}

  /** 默认 profile：strict（最保守）。 */
  public static readonly DEFAULT_PROFILE: WitnessProfile = 'strict';

  /** 按 profile 封顶 candidate 档位。 */
  public static seal(request: WitnessProfileRequest): WitnessProfileVerdict {
    const reasons: WitnessProfileProblemCode[] = [];
    const candidate = WitnessProfilePolicy.normalizeTier(request?.candidate);
    const profile = WitnessProfilePolicy.normalizeProfile(request?.profile);
    if (candidate !== request?.candidate || (request?.profile === undefined ? profile : request.profile) !== profile) {
      reasons.push('INVALID_INPUT');
    }

    let tier = candidate;
    const hasAnchor = request?.hasExternalAnchor === true;
    const quorumSafe = request?.quorumSafe === true;

    // 封顶 1：quorum 不安全 ⇒ witnessed 不可信，降到 anchored。
    if (tier === 'witnessed' && !quorumSafe) {
      tier = 'anchored';
      reasons.push('QUORUM_UNSAFE');
    }

    // 封顶 2：按 profile 处理「缺外部锚但仍是 witnessed」。
    if (tier === 'witnessed' && !hasAnchor) {
      if (profile === 'strict') {
        tier = 'anchored';
        reasons.push('STRICT_REQUIRES_EXTERNAL_ANCHOR');
      } else {
        reasons.push('BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR');
      }
    }

    return {
      tier,
      profile,
      downgraded: TIER_INDEX.get(tier)! < TIER_INDEX.get(candidate)!,
      reasons,
    };
  }

  /** 非法档位归一为 self-consistent。 */
  private static normalizeTier(value: unknown): ReceiptTrustTier {
    return typeof value === 'string' && TIER_INDEX.has(value)
      ? value as ReceiptTrustTier
      : 'self-consistent';
  }

  /** 非法 profile 归一为 strict。 */
  private static normalizeProfile(value: unknown): WitnessProfile {
    return value === 'balanced' ? 'balanced' : 'strict';
  }
}
