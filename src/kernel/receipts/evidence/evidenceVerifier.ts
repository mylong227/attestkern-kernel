import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidencePolicy } from '../../../contracts/ports/receipts/evidencePolicy.ts';
import type { EvidenceVerdict } from '../../../contracts/ports/receipts/evidenceVerdict.ts';
import { EvidenceEnvelopeBuilder } from './evidenceEnvelopeBuilder.ts';

/**
 * 证据信封离线验证器（fail-closed）。
 *
 * 顺序：形状 → 版本 → payload 哈希重算 → 签名验签 → 受信主体 → 外部锚策略。
 * 任一不满足即 valid=false 并给出机读原因；验签函数由调用方注入（公钥/信任根在边界之外）。
 */
export class EvidenceVerifier {
  /** 缺省策略：要求外部锚、不限制 signerId。 */
  private static readonly DEFAULT_POLICY: EvidencePolicy = {
    requireAnchor: true,
    trustedSigners: [],
  };

  /**
   * @param envelope 待验证信封。
   * @param verify 验签函数（签署输入字节 + 签名字节 → 是否有效）。
   * @param policy 验证策略（缺省要求外部锚）。
   */
  public static verify(
    envelope: EvidenceEnvelope | null | undefined,
    verify: (bytes: Uint8Array, signature: Uint8Array) => boolean,
    policy: EvidencePolicy = EvidenceVerifier.DEFAULT_POLICY,
  ): EvidenceVerdict {
    const reasons: string[] = [];
    if (envelope === null || envelope === undefined) {
      return { valid: false, reasons: ['MISSING_ENVELOPE'], hashMatches: false, signatureValid: false, anchorPresent: false };
    }
    if (envelope.version !== 1) reasons.push('BAD_VERSION');
    const hashMatches = EvidenceVerifier.hashOf(envelope.payload) === envelope.payloadHash;
    if (!hashMatches) reasons.push('HASH_MISMATCH');
    const signingBytes = EvidenceEnvelopeBuilder.signingBytes(envelope.payloadType, envelope.payloadHash);
    const signatureBytes = EvidenceVerifier.signatureBytes(envelope.signature);
    const signatureValid = signatureBytes !== null && verify(signingBytes, signatureBytes);
    if (!signatureValid) reasons.push('BAD_SIGNATURE');
    if (policy.trustedSigners.length > 0 && !policy.trustedSigners.includes(envelope.signerId)) {
      reasons.push('UNTRUSTED_SIGNER');
    }
    const anchorPresent = envelope.anchors.length > 0;
    if (policy.requireAnchor && !anchorPresent) reasons.push('MISSING_ANCHOR');
    return { valid: reasons.length === 0, reasons, hashMatches, signatureValid, anchorPresent };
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
