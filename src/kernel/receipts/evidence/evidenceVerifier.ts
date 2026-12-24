import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceAnchor } from '../../../contracts/ports/receipts/evidenceAnchor.ts';
import type { EvidencePolicy } from '../../../contracts/ports/receipts/evidencePolicy.ts';
import type { EvidenceVerdict } from '../../../contracts/ports/receipts/evidenceVerdict.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { EvidenceEnvelopeBuilder } from './evidenceEnvelopeBuilder.ts';
import { EvidenceEnvelopeGuard } from './evidenceEnvelopeGuard.ts';
import { InTotoStatements } from './inTotoStatements.ts';
import { Ed25519PublicKey } from '../../../foundation/ed25519PublicKey.ts';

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

  private static readonly POLICY_SHAPE = Shape.objectOf({
    requireAnchor: Shape.isBoolean,
    trustedSigners: Shape.arrayOf(Shape.matching(/\S/u)),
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
    if (!EvidenceEnvelopeGuard.isEnvelope(envelope)) return EvidenceVerifier.invalid('MALFORMED_ENVELOPE');
    if (!Shape.isObject(policy) || !EvidenceVerifier.POLICY_SHAPE(policy)) {
      return EvidenceVerifier.invalid('INVALID_POLICY');
    }
    if (typeof verify !== 'function') return EvidenceVerifier.invalid('VERIFY_CALLBACK_MISSING');
    const value = envelope as EvidenceEnvelope;
    const reasons: string[] = [];
    if (value.version !== 1) reasons.push('BAD_VERSION');
    const hashMatches = EvidenceVerifier.hashOf(value.payload) === value.payloadHash;
    if (!hashMatches) reasons.push('HASH_MISMATCH');
    const statement = EvidenceVerifier.inspectStatement(value.payload);
    if (!statement.canonical) reasons.push('PAYLOAD_NOT_CANONICAL');
    if (!statement.valid) reasons.push('INVALID_IN_TOTO_STATEMENT');
    const signingBytes = EvidenceEnvelopeBuilder.signingBytes(value.payloadType, value.payload);
    const signatureBytes = EvidenceVerifier.signatureBytes(value.signature);
    let signatureValid = false;
    if (signatureBytes !== null) {
      try {
        signatureValid = verify(value.signerId, signingBytes, signatureBytes) === true;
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
      if (typeof anchorVerifier !== 'function') {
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

  /**
   * 用调用方带外钉住的 Ed25519 公钥表做离线验证；缺 signerId 对应公钥即拒绝。
   * @param envelope 证据信封。
   * @param publicKeys signerId → SPKI PEM / ssh-ed25519 公钥。
   * @param policy 验证策略（缺省要求锚）。
   * @param anchorVerifier 外部锚验证回调。
   */
  public static verifyEd25519(
    envelope: unknown,
    publicKeys: Readonly<Record<string, string>>,
    policy: EvidencePolicy = EvidenceVerifier.DEFAULT_POLICY,
    anchorVerifier?: (anchor: EvidenceAnchor, payloadHash: string) => boolean,
  ): EvidenceVerdict {
    if (!Shape.isObject(publicKeys)) return EvidenceVerifier.invalid('INVALID_TRUST_STORE');
    const verify = (signerId: string, bytes: Uint8Array, signature: Uint8Array): boolean => {
      const key = publicKeys[signerId];
      if (typeof key !== 'string' || key.trim() === '') return false;
      return Ed25519PublicKey.verifyMaterial(
        Buffer.from(bytes),
        Buffer.from(signature).toString('base64url'),
        key,
        'base64url',
      );
    };
    return EvidenceVerifier.verify(envelope, verify, policy, anchorVerifier);
  }

  /** payload 必须是规范化的 in-toto Statement v1 JSON。 */
  private static inspectStatement(payload: string): { readonly canonical: boolean; readonly valid: boolean } {
    try {
      const parsed: unknown = JSON.parse(payload);
      return {
        canonical: Jcs.serialize(parsed) === payload,
        valid: InTotoStatements.isStatement(parsed),
      };
    } catch {
      return { canonical: false, valid: false };
    }
  }

  /** 单个锚必须带合法时间且由调用方信任根验证。 */
  private static verifyAnchor(
    anchor: EvidenceAnchor,
    payloadHash: string,
    verifier: (anchor: EvidenceAnchor, payloadHash: string) => boolean,
  ): boolean {
    if (!Number.isFinite(Date.parse(anchor.anchoredAt))) return false;
    try {
      return verifier(anchor, payloadHash) === true;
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
    if (!/^[a-f0-9]{128}$/iu.test(hex)) return null;
    return new Uint8Array(Buffer.from(hex, 'hex'));
  }
}
