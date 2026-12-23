import type { SigstoreBundleVerdict } from '../../../contracts/ports/receipts/sigstoreBundleVerdict.ts';
import type { SigstoreBundlePolicy } from '../../../contracts/ports/receipts/sigstoreBundlePolicy.ts';
import type { SigstoreTlogEntry } from '../../../contracts/ports/receipts/sigstoreTlogEntry.ts';
import type { TufTrustRoot } from '../../../contracts/ports/receipts/tufTrustRoot.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { TufTrustRootResolver } from './tufTrustRootResolver.ts';
import { SigstoreBundleVerifier } from './sigstoreBundleVerifier.ts';

/**
 * TUF 钉住的 bundle 验证器：把 SigstoreBundleVerifier 的硬编码信任根 pin 换成
 * 经 TUF 解析器实时校验的信任根，并追加"信任根新鲜度"门禁——
 * bundle 的透明日志集成时间必须落在 TUF 根的有效期内，防旧根/过期根验过新证据。
 *
 * 信任根与验签材料均由宿主注入（边界外），内核零网络、零私钥。
 */
export class TufPinnedBundleVerifier {
  private static readonly BUNDLE_SHAPE = Shape.objectOf({
    verificationMaterial: Shape.objectOf({
      tlogEntries: Shape.optional(Shape.arrayOf(Shape.objectOf({
        integratedTime: Shape.isNonNegativeInt,
      }))),
    }),
  });

  private constructor() {}

  /**
   * 用 TUF 校验后的信任根验证 bundle。
   * @param snapshot 宿主注入的 TUF 根（不可信输入）。
   * @param bundle 待验 bundle。
   * @param identity 签发身份。
   * @param issuer 签发方 issuer。
   * @param nowMs 当前时刻（Unix ms）。
   * @param verifySignature 验签端口。
   * @param verifyTlog 透明日志包含证明验证端口。
   * @param minimumVersion 已知最低根版本（防回滚）。
   */
  public static verify(
    snapshot: unknown,
    bundle: unknown,
    identity: string,
    issuer: string,
    nowMs: number,
    verifySignature: (material: unknown, signingBytes: Uint8Array, signature: Uint8Array) => boolean,
    verifyTlog?: (entry: SigstoreTlogEntry, payloadHash: string) => boolean,
    minimumVersion = 1,
  ): SigstoreBundleVerdict {
    const root = TufTrustRootResolver.resolve(snapshot, nowMs, minimumVersion);
    if (root === null) {
      return {
        valid: false, reasons: ['TUF_ROOT_INVALID'],
        signatureValid: false, identityBound: false, tlogVerified: false,
      };
    }
    const policy: SigstoreBundlePolicy = {
      trustedRootDigest: root.digest,
      identity,
      issuer,
      requireTlog: false,
    };
    const verdict = SigstoreBundleVerifier.verify(bundle, policy, verifySignature, verifyTlog);
    if (!verdict.valid) return verdict;
    if (!TufPinnedBundleVerifier.fresh(bundle, root)) {
      return TufPinnedBundleVerifier.withReason(verdict, 'TRUST_ROOT_EXPIRED_FOR_EVIDENCE');
    }
    return verdict;
  }

  /** tlog 集成时间（秒）落入根有效期 [validFromMs, expiresAtMs)；无条目时以根当前有效为准。 */
  private static fresh(bundle: unknown, root: TufTrustRoot): boolean {
    if (!Shape.isObject(bundle) || !TufPinnedBundleVerifier.BUNDLE_SHAPE(bundle)) return false;
    const material = (bundle as { verificationMaterial: { tlogEntries?: readonly { integratedTime: number }[] } }).verificationMaterial;
    const entries = material.tlogEntries ?? [];
    if (entries.length === 0) return true;
    return entries.every((entry) => {
      const integratedMs = entry.integratedTime * 1_000;
      return integratedMs >= root.validFromMs && integratedMs < root.expiresAtMs;
    });
  }

  private static withReason(
    verdict: SigstoreBundleVerdict,
    reason: string,
  ): SigstoreBundleVerdict {
    return { ...verdict, valid: false, reasons: [reason, ...verdict.reasons] };
  }
}
