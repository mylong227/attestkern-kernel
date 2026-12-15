import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceSealInput } from '../../../contracts/ports/receipts/evidenceSealInput.ts';
import { Jcs } from '../jcs.ts';

/**
 * 证据信封构建器（DSSE 风格）：把 Statement 规范化、算哈希、对 `payloadType:payloadHash` 签名。
 *
 * 签名主体由调用方注入（可放在 agent 信任边界之外的网关 / daemon），内核不持有私钥。
 * 构建失败（非法 JSON / 签名异常）fail-closed 返回 null，绝不产出半成品信封。
 */
export class EvidenceEnvelopeBuilder {
  /** DSSE 签署输入前缀（分离 payloadType 与摘要，防签名域混淆）。 */
  private static readonly SIGN_PREFIX = 'DSSEv1:';

  /**
   * 构建并签名证据信封。
   * @param input 构建输入。
   * @returns 信封；失败返回 null。
   */
  public static seal(input: EvidenceSealInput): EvidenceEnvelope | null {
    try {
      const payload = Jcs.serialize(input.statement);
      const payloadHash = createHash('sha256').update(payload, 'utf8').digest('hex');
      const signingInput = `${EvidenceEnvelopeBuilder.SIGN_PREFIX}${input.payloadType}:${payloadHash}`;
      const signature = Buffer.from(input.sign(new TextEncoder().encode(signingInput))).toString('hex');
      if (signature === '') return null;
      return {
        version: 1,
        payloadType: input.payloadType,
        payload,
        payloadHash,
        signerId: input.signerId,
        signature,
        anchors: input.anchors ?? [],
      };
    } catch {
      return null;
    }
  }

  /**
   * 重建签署输入（供离线验证器复用，口径唯一）。
   * @param payloadType payload 类型 URI。
   * @param payloadHash payload 哈希。
   * @returns 签署输入字节。
   */
  public static signingBytes(payloadType: string, payloadHash: string): Uint8Array {
    return new TextEncoder().encode(
      `${EvidenceEnvelopeBuilder.SIGN_PREFIX}${payloadType}:${payloadHash}`,
    );
  }
}
