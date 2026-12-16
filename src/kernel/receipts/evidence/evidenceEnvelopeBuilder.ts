import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceSealInput } from '../../../contracts/ports/receipts/evidenceSealInput.ts';
import { Jcs } from '../jcs.ts';

/**
 * 证据信封构建器：把 Statement 规范化、算哈希，并对标准 DSSE PAE 签名。
 *
 * 签名主体由调用方注入（可放在 agent 信任边界之外的网关 / daemon），内核不持有私钥。
 * 构建失败（非法 JSON / 签名异常）fail-closed 返回 null，绝不产出半成品信封。
 */
export class EvidenceEnvelopeBuilder {
  /** DSSE 签署输入前缀（分离 payloadType 与摘要，防签名域混淆）。 */
  private static readonly SIGN_PREFIX = 'DSSEv1 ';

  /**
   * 构建并签名证据信封。
   * @param input 构建输入。
   * @returns 信封；失败返回 null。
   */
  public static seal(input: EvidenceSealInput): EvidenceEnvelope | null {
    try {
      const payload = Jcs.serialize(input.statement);
      const payloadHash = createHash('sha256').update(payload, 'utf8').digest('hex');
      if (input.payloadType.trim() === '' || input.signerId.trim() === '') return null;
      const signature = Buffer.from(input.sign(EvidenceEnvelopeBuilder.signingBytes(input.payloadType, payload))).toString('hex');
      if (signature === '' || signature.length % 2 !== 0) return null;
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
   * @param payload 规范化后的原始 payload 字节对应文本。
   * @returns 签署输入字节。
   */
  public static signingBytes(payloadType: string, payload: string): Uint8Array {
    const prefix = `${EvidenceEnvelopeBuilder.SIGN_PREFIX}${String(Buffer.byteLength(payloadType, 'utf8'))} ${payloadType} ${String(Buffer.byteLength(payload, 'utf8'))} `;
    return new Uint8Array(Buffer.concat([Buffer.from(prefix, 'utf8'), Buffer.from(payload, 'utf8')]));
  }
}
