import type { SigstoreBundleVerdict } from '../../../contracts/ports/receipts/sigstoreBundleVerdict.ts';
import type { SigstoreBundlePolicy } from '../../../contracts/ports/receipts/sigstoreBundlePolicy.ts';
import type { SigstoreBundleV03 } from '../../../contracts/ports/receipts/sigstoreBundleV03.ts';
import type { SigstoreTlogEntry } from '../../../contracts/ports/receipts/sigstoreTlogEntry.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { EvidenceEnvelopeBuilder } from './evidenceEnvelopeBuilder.ts';

/**
 * Sigstore bundle v0.3 离线验证器（P0-A 标准证据形态）。
 *
 * 验证顺序：形状 → 信任根/身份钉住 → DSSE PAE 重算签名 → 透明日志包含证明。
 * 签名与 tlog 验证器由宿主注入（密钥/信任根在 agent 边界之外）；任一失败 fail-closed。
 * 这是内核侧可复核的证据链，**不**把"bundle 结构正确"冒充为"cosign 官方验证已通过"。
 */
export class SigstoreBundleVerifier {
  private static readonly HASH = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly POLICY = Shape.objectOf({
    trustedRootDigest: SigstoreBundleVerifier.HASH,
    identity: Shape.matching(/\S/u),
    issuer: Shape.matching(/\S/u),
    requireTlog: Shape.isBoolean,
  });
  private static readonly BUNDLE = Shape.objectOf({
    mediaType: Shape.literal('application/vnd.dev.sigstore.bundle.v0.3+json'),
    dsseEnvelope: Shape.objectOf({
      payloadType: Shape.matching(/\S/u),
      payload: Shape.matching(/^[A-Za-z0-9+/=]+$/u),
      signatures: Shape.nonEmptyArrayOf(Shape.objectOf({
        keyid: Shape.optional(Shape.isString),
        sig: Shape.matching(/^[A-Za-z0-9+/=]+$/u),
      })),
    }),
    verificationMaterial: Shape.objectOf({
      certificate: Shape.optional(Shape.isString),
      publicKey: Shape.optional(Shape.isString),
      trustRootDigest: Shape.optional(SigstoreBundleVerifier.HASH),
      tlogEntries: Shape.optional(Shape.arrayOf(Shape.objectOf({
        logIndex: Shape.isNonNegativeInt,
        logId: Shape.matching(/^[a-f0-9]{64}$/u),
        inclusionProof: Shape.isObject,
        integratedTime: Shape.isNonNegativeInt,
      }))),
    }),
  });

  private constructor() {}

  /** 离线验证 bundle；不抛异常，所有失败转成机读 reason。 */
  public static verify(
    bundle: unknown,
    policy: SigstoreBundlePolicy,
    verifySignature: (material: unknown, signingBytes: Uint8Array, signature: Uint8Array) => boolean,
    verifyTlog?: (entry: SigstoreTlogEntry, payloadHash: string) => boolean,
  ): SigstoreBundleVerdict {
    if (!Shape.isObject(policy) || !SigstoreBundleVerifier.POLICY(policy)) {
      return SigstoreBundleVerifier.invalid('INVALID_POLICY');
    }
    if (!Shape.isObject(bundle) || !SigstoreBundleVerifier.BUNDLE(bundle)) {
      return SigstoreBundleVerifier.invalid('MALFORMED_BUNDLE');
    }
    const value = bundle as SigstoreBundleV03;
    const reasons: string[] = [];
    const material = value.verificationMaterial;
    if (material.trustRootDigest !== policy.trustedRootDigest) reasons.push('TRUST_ROOT_MISMATCH');
    const identityBound = SigstoreBundleVerifier.identityBound(material.certificate, policy);
    if (!identityBound) reasons.push('IDENTITY_NOT_BOUND');
    const payloadBytes = Buffer.from(value.dsseEnvelope.payload, 'base64');
    const payloadHash = payloadBytes.toString('hex');
    const signingBytes = EvidenceEnvelopeBuilder.signingBytes(
      value.dsseEnvelope.payloadType,
      payloadBytes.toString('utf8'),
    );
    let signatureValid = false;
    for (const signature of value.dsseEnvelope.signatures) {
      try {
        if (verifySignature(material, signingBytes, Buffer.from(signature.sig, 'base64')) === true) {
          signatureValid = true;
          break;
        }
      } catch {
        // 验签端口异常按失败处理，继续下一个签名；全部失败即最终拒绝。
      }
    }
    if (!signatureValid) reasons.push('BAD_SIGNATURE');
    const entries = material.tlogEntries ?? [];
    if (policy.requireTlog && entries.length === 0) reasons.push('MISSING_TLOG');
    let tlogVerified = false;
    for (const entry of entries) {
      try {
        if (typeof verifyTlog === 'function' && verifyTlog(entry, payloadHash) === true) {
          tlogVerified = true;
          break;
        }
      } catch {
        // fail-closed：验证端口异常不作为通过。
      }
    }
    if ((policy.requireTlog || entries.length > 0) && !tlogVerified) reasons.push('TLOG_NOT_VERIFIED');
    return { valid: reasons.length === 0, reasons, signatureValid, identityBound, tlogVerified };
  }

  /** 身份/issuer 绑定：证书文本必须同时出现两者；无证书只能靠注入的签名端口自证，拒绝放行。 */
  private static identityBound(certificate: string | undefined, policy: SigstoreBundlePolicy): boolean {
    if (typeof certificate !== 'string' || certificate.trim() === '') return false;
    return certificate.includes(policy.identity) && certificate.includes(policy.issuer);
  }

  private static invalid(reason: string): SigstoreBundleVerdict {
    return { valid: false, reasons: [reason], signatureValid: false, identityBound: false, tlogVerified: false };
  }
}
