import { generateKeyPair } from "jose";
import type { KeyObject } from "node:crypto";
import { createPublicKey, sign as signSync, verify as verifySync } from "node:crypto";
import { ErrorMessage } from "../../../util/errorMessage.ts";
import type { ReceiptSigner } from "../../receiptChain.ts";
import type { JoseReceiptSignerOptions } from "../joseSigner/joseReceiptSignerOptions.ts";
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';

export class JoseReceiptSigner implements ReceiptSigner {
  public readonly alg = 'EdDSA' as const;
  public readonly kid: string;
  private readonly privateKey: KeyObject | Uint8Array;

  private constructor(kid: string, privateKey: KeyObject | Uint8Array) {
    this.kid = kid;
    this.privateKey = privateKey;
  }

  /**
   * 构造签名器：注入私钥，或现场生成（kid 必填——信任根按 kid 查公钥）。
   * @param options 选项。
   * @returns 就绪的签名器（私钥已定）。
   */
  public static async create(options: JoseReceiptSignerOptions): Promise<JoseReceiptSigner> {
    if (options.privateKey !== undefined) {
      return new JoseReceiptSigner(options.kid, options.privateKey);
    }
    const pair = (await generateKeyPair('EdDSA', { extractable: true })) as unknown as {
      privateKey: KeyObject;
    };
    return new JoseReceiptSigner(options.kid, pair.privateKey);
  }

  /**
   * 导出公钥（SPKI PEM）——签发方把 kid → 公钥登记进信任根/对外发布的凭证表。
   * 复核方拿这张表离线验签（m5-offline-verify）。
   * @returns SPKI PEM 字符串。
   */
  public publicSpki(): string {
    try {
      // 私钥可能是 node KeyObject 或 jose/webcrypto CryptoKey——两者 createPublicKey 都接受。
      return createPublicKey(this.privateKey as never).export({ type: 'spki', format: 'pem' }).toString();
    } catch (error) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `publicSpki() 无法从当前私钥形态导出公钥：${String(ErrorMessage.of(error))}`,
      );
    }
  }

  /** @inheritdoc ReceiptSigner.sign */
  public async sign(payloadBytes: Uint8Array): Promise<Uint8Array> {
    // 语义（与 ReceiptSignature.value 的契约一致）：**对 payload 裸字节**直接签名。
    // 不用 JWS FlattenedSign——它签的是 signing input（base64url(header).base64url(payload)），
    // 与复核端「重算 JCS 字节 → one-shot 验签」的口径不一致（首版实测验签全败的根因）。
    const key: unknown = this.privateKey;
    if (typeof key === 'object' && key !== null && 'algorithm' in key && 'type' in key) {
      // webcrypto CryptoKey（jose generateKeyPair 的形态）
      const bytes = new Uint8Array(payloadBytes);
      const sig = await crypto.subtle.sign('Ed25519', key as never, bytes);
      return new Uint8Array(sig);
    }
    return new Uint8Array(signSync(null, payloadBytes, key as never));
  }

  /** 导出公钥的验签自检（构造期冒烟，帮助诊断密钥形态问题）。 */
  public async selfTest(payloadBytes: Uint8Array): Promise<boolean> {
    const sig = await this.sign(payloadBytes);
    return verifySync(null, payloadBytes, createPublicKey(this.publicSpki()), sig);
  }
}
