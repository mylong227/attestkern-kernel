import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceAnchor } from '../../../contracts/ports/receipts/evidenceAnchor.ts';
import type { EvidencePolicy } from '../../../contracts/ports/receipts/evidencePolicy.ts';
import type { EvidenceVerdict } from '../../../contracts/ports/receipts/evidenceVerdict.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';
import { EvidenceEnvelopeBuilder } from './evidenceEnvelopeBuilder.ts';

/**
 * 证据信封离线验证器（fail-closed）。
 *
 * 顺序：形状 → 版本 → payload 哈希重算 → DSSE PAE 验签 → 受信主体 → 外部锚验证。
 * 任一不满足即 valid=false 并给出机读原因；验签函数由调用方注入（公钥/信任根在边界之外）。
 */
export class EvidenceVerifier {
  /** 缺省策略：要求外部锚、不限制 signerId。 */
  private static readonly DEFAULT_POLICY: EvidencePolicy = {
    requireAnchor: true,
    trustedSigners: [],
  };

  /** 运行时形状守卫：外部 JSON 先按 unknown 收窄，畸形输入不得抛裸 TypeError。 */
  private static readonly ENVELOPE_SHAPE = Shape.objectOf({
    version: Shape.isNumber,
    payloadType: Shape.matching(/\S/u),
    payload: Shape.isString,
    payloadHash: Shape.isString,
    signerId: Shape.matching(/\S/u),
    signature: Shape.isString,
    anchors: Shape.arrayOf(Shape.objectOf({
      kind: Shape.literal('rfc3161', 'rekor', 'ots'),
      value: Shape.matching(/\S/u),
      anchoredAt: Shape.isString,
    })),
  });

  /**
   * @param envelope 待验证信封（不可信输入）。
   * @param verify 验签函数（signerId + DSSE PAE 字节 + 签名字节 → 是否有效）。
   * @param policy 验证策略（缺省要求外部锚）。
   * @param anchorVerifier 外部锚验证器；缺省时带锚信封一律拒绝。
   */
  public static verify(
    envelope: unknown,
    verify: (signerId: string, bytes: Uint8Array, signature: Uint8Array) => boolean,
    policy: EvidencePolicy = EvidenceVerifier.DEFAULT_POLICY,
    anchorVerifier?: (anchor: EvidenceAnchor, payloadHash: string) => boolean,
  ): EvidenceVerdict {
    if (envelope === null || envelope === undefined) return EvidenceVerifier.invalid('MISSING_ENVELOPE');
    if (!EvidenceVerifier.ENVELOPE_SHAPE(envelope)) return EvidenceVerifier.invalid('MALFORMED_ENVELOPE');
    const value = envelope as EvidenceEnvelope;
    const reasons: string[] = [];
    if (value.version !== 1) reasons.push('BAD_VERSION');
    const hashMatches = EvidenceVerifier.hashOf(value.payload) === value.payloadHash;
    if (!hashMatches) reasons.push('HASH_MISMATCH');
    const signingBytes = EvidenceEnvelopeBuilder.signingBytes(value.payloadType, value.payload);
    const signatureBytes = EvidenceVerifier.signatureBytes(value.signature);
    let signatureValid = false;
    if (signatureBytes !== null) {
      try {
        signatureValid = verify(value.signerId, signingBytes, signatureBytes);
      } catch {
        signatureValid = false;
      }
    }
    if (!signatureValid) reasons.push('BAD_SIGNATURE');
    if (policy.trustedSigners.length > 0 && !policy.trustedSigners.includes(value.signerId)) {
      reasons.push('UNTRUSTED_SIGNER');
    }
    const anchorPresent = value.anchors.length > 0;
    if (policy.requireAnchor && !anchorPresent) reasons.push('MISSING_ANCHOR');
    let anchorsVerified = false;
    if (anchorPresent) {
      if (anchorVerifier === undefined) {
        reasons.push('ANCHOR_VERIFIER_MISSING');
      } else {
        anchorsVerified = value.anchors.every((anchor) =>
          EvidenceVerifier.verifyAnchor(anchor, value.payloadHash, anchorVerifier));
        if (!anchorsVerified) reasons.push('ANCHOR_INVALID');
      }
    }
    return {
      valid: reasons.length === 0,
      reasons,
      hashMatches,
      signatureValid,
      anchorPresent,
      anchorVerified: anchorsVerified,
    };
  }

  /** 单个锚必须带合法时间且由调用方信任根验证。 */
  private static verifyAnchor(
    anchor: EvidenceAnchor,
    payloadHash: string,
    verifier: (anchor: EvidenceAnchor, payloadHash: string) => boolean,
  ): boolean {
    if (!Number.isFinite(Date.parse(anchor.anchoredAt))) return false;
    try {
      return verifier(anchor, payloadHash);
    } catch {
      return false;
    }
  }

  /** 结构/缺信封失败的统一 fail-closed 结果。 */
  private static invalid(reason: string): EvidenceVerdict {
    return {
      valid: false,
      reasons: [reason],
      hashMatches: false,
      signatureValid: false,
      anchorPresent: false,
      anchorVerified: false,
    };
  }

  /** payload 的 SHA-256（与构建器同口径）。 */
  private static hashOf(payload: string): string {
    return createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  /** hex 签名转字节；非法 hex 返回 null（fail-closed）。 */
  private static signatureBytes(hex: string): Uint8Array | null {
    if (!/^[a-f0-9]+$/iu.test(hex) || hex.length % 2 !== 0) return null;
    return new Uint8Array(Buffer.from(hex, 'hex'));
  }
}
