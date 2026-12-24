import { createHash } from 'node:crypto';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { EvidenceAnchor } from '../../../contracts/ports/receipts/evidenceAnchor.ts';
import type { EvidenceSealInput } from '../../../contracts/ports/receipts/evidenceSealInput.ts';
import type { EvidenceSignerPort } from '../../../contracts/ports/receipts/evidenceSignerPort.ts';
import type { EvidenceSigningRequest } from '../../../contracts/ports/receipts/evidenceSigningRequest.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { EvidenceAnchorGuard } from './evidenceAnchorGuard.ts';
import { InTotoStatements } from './inTotoStatements.ts';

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
      const prepared = EvidenceEnvelopeBuilder.prepare(input);
      if (prepared === null || input.signerId.trim() === '') return null;
      return EvidenceEnvelopeBuilder.finish(
        prepared,
        input.signerId,
        input.sign(EvidenceEnvelopeBuilder.signingBytes(input.payloadType, prepared.payload)),
      );
    } catch {
      return null;
    }
  }

  /**
   * 异步边界外签名：私钥/HSM/daemon 通过 EvidenceSignerPort 注入，内核不接触私钥。
   * @param request Statement 与可选锚请求。
   * @param signer 外部签名端口。
   * @returns 信封；形状、签名或签名端口失败均返回 null。
   */
  public static async sealWithSigner(
    request: EvidenceSigningRequest,
    signer: EvidenceSignerPort,
  ): Promise<EvidenceEnvelope | null> {
    try {
      if (signer.signerId.trim() === '') return null;
      const prepared = EvidenceEnvelopeBuilder.prepare(request);
      if (prepared === null) return null;
      const signature = await signer.sign(
        EvidenceEnvelopeBuilder.signingBytes(request.payloadType, prepared.payload),
      );
      return EvidenceEnvelopeBuilder.finish(prepared, signer.signerId, signature);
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

  /** Ed25519 原始签名固定 64 字节。 */
  private static readonly ED25519_SIGNATURE_BYTES = 64;

  /** 统一校验 Statement/锚并生成规范 payload 与哈希。 */
  private static prepare(input: EvidenceSigningRequest): {
    readonly payload: string;
    readonly payloadHash: string;
    readonly anchors: readonly EvidenceAnchor[];
  } | null {
    if (input.payloadType !== InTotoStatements.PAYLOAD_TYPE ||
        !InTotoStatements.isStatement(input.statement)) return null;
    const anchors = input.anchors ?? [];
    if (!EvidenceAnchorGuard.isAnchorArray(anchors)) return null;
    const payload = Jcs.serialize(input.statement);
    return {
      payload,
      payloadHash: createHash('sha256').update(payload, 'utf8').digest('hex'),
      anchors,
    };
  }

  /** 统一验证 64 字节签名并落地信封。 */
  private static finish(
    prepared: {
      readonly payload: string;
      readonly payloadHash: string;
      readonly anchors: readonly EvidenceAnchor[];
    },
    signerId: string,
    signatureBytes: Uint8Array,
  ): EvidenceEnvelope | null {
    if (!(signatureBytes instanceof Uint8Array) || signatureBytes.length !== EvidenceEnvelopeBuilder.ED25519_SIGNATURE_BYTES) {
      return null;
    }
    return {
      version: 1,
      payloadType: InTotoStatements.PAYLOAD_TYPE,
      payload: prepared.payload,
      payloadHash: prepared.payloadHash,
      signerId,
      signature: Buffer.from(signatureBytes).toString('hex'),
      anchors: prepared.anchors,
    };
  }
}
