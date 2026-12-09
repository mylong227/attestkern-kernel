import { compactVerify, importSPKI } from 'jose';
import type { webcrypto } from 'node:crypto';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';
import type { A2aAgentCard } from './a2aAgentCard.ts';
import { A2aProtocol } from './a2aProtocol.ts';

/**
 * A2A v1.0 AgentCard **JWS 验签器**（RESEARCH-A 次线 R6）。
 *
 * v1.0 的信任锚是**公钥**而非卡内自声明：卡以 EdDSA 紧凑 JWS 承载，复核方用发布方
 * 登记的公钥验签，`protocolVersion` 必须命中白名单。与 2026-11 已删树的差别：这里
 * **只验不签**（签发属服务端运维面，宿主用既有 JoseReceiptSigner 即可产出卡签名）。
 *
 * 输入形态（v1.0 `GET /card` 的 `application/jwt` 响应体）：紧凑 JWS 三段式，
 * payload 为 {@link A2aAgentCard}。
 */
export class A2aCardVerifier {
  private constructor() {}

  /**
   * 验签并解析 AgentCard。
   * @param compactJws 紧凑 JWS（`header.payload.signature`）。
   * @param spkiPem 发布方公钥（SPKI PEM；信任根按 kid/指纹登记）。
   * @returns 验签通过的卡（版本已复核）。
   * @throws OmniError VERIFICATION_FAILED（签名不符） / INVALID_ARGUMENT（版本越界/形状不符）。
   */
  public static async verify(compactJws: string, spkiPem: string): Promise<A2aAgentCard> {
    let publicKey: webcrypto.CryptoKey | Uint8Array;
    try {
      publicKey = await importSPKI(spkiPem, 'EdDSA');
    } catch (error) {
      throw new OmniError(ErrorCode.INVALID_ARGUMENT, `A2A 卡公钥不可导入：${error instanceof Error ? error.message : String(error)}`);
    }
    let payloadBytes: Uint8Array;
    try {
      const result = await compactVerify(compactJws.replace(/\s+/g, ''), publicKey, { algorithms: ['EdDSA'] });
      payloadBytes = result.payload;
    } catch (error) {
      throw new OmniError(ErrorCode.VERIFICATION_FAILED, `A2A 卡验签失败：${error instanceof Error ? error.message : String(error)}`);
    }
    let card: A2aAgentCard;
    try {
      card = JSON.parse(new TextDecoder().decode(payloadBytes)) as A2aAgentCard;
    } catch (error) {
      throw new OmniError(ErrorCode.INVALID_ARGUMENT, `A2A 卡 payload 非法 JSON：${error instanceof Error ? error.message : String(error)}`);
    }
    if (card.protocolVersion === undefined || !A2aProtocol.SUPPORTED_VERSIONS.includes(card.protocolVersion)) {
      throw new OmniError(ErrorCode.INVALID_ARGUMENT, `A2A 卡 protocolVersion 越界：${String(card.protocolVersion)}`);
    }
    if (typeof card.name !== 'string' || typeof card.url !== 'string') {
      throw new OmniError(ErrorCode.INVALID_ARGUMENT, 'A2A 卡缺少 name/url');
    }
    return card;
  }
}
