import {
  createHash,
  createPublicKey,
  verify as cryptoVerify,
  X509Certificate,
} from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { DerError } from './derError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';
import type { Rfc3161SignatureAlgorithm } from './rfc3161Oids.ts';
import type { Rfc3161TrustInput } from './rfc3161Verifier.ts';



/** 信任输入解析结果。 */
export interface TrustMaterial {
  readonly key: KeyObject;
  readonly fingerprint: string;
}

/**
 * RFC 3161 的**信任材料解析与签名验证**（从 Rfc3161Verifier 拆出）。
 *
 * 只回答两件事：调用方给的信任输入能解析成哪把公钥（SPKI / 证书），以及 CMS 签名
 * 在该公钥下是否通过。不判证书链、不判吊销、不构造结论。
 */
export class Rfc3161TrustResolver {
  private constructor() {}



  /**
   * 用信任输入解析出公钥与指纹。
   * @param trust 信任输入。
   * @returns 公钥 + 指纹。
   * @throws Error 信任材料不可解析时抛出（调用处转成 `untrusted`）。
   */
  public static resolveTrust(trust: Rfc3161TrustInput): TrustMaterial {
    if (trust.kind === 'spki') {
      if (trust.publicKeyPem.trim() === '') {
        throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.1'));
      }
      const key = createPublicKey({ key: trust.publicKeyPem, format: 'pem' });
      return { key, fingerprint: Rfc3161TrustResolver.fingerprintOf(key) };
    }
    if (trust.kind === 'certificate') {
      if (trust.certificatePem.trim() === '') {
        throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.2'));
      }
      const certificate = new X509Certificate(trust.certificatePem);
      return {
        key: certificate.publicKey,
        fingerprint: Rfc3161TrustResolver.fingerprintOf(certificate.publicKey),
      };
    }
    throw new DerError(KernelTexts.get('rfc3161Verifier.resolveTrust.error.3'));
  }



  /**
   * 公钥指纹：SPKI DER 的 SHA-256（冒号大写十六进制，形如 X.509 fingerprint）。
   * @param key 公钥。
   * @returns 指纹文本。
   */
  private static fingerprintOf(key: KeyObject): string {
    const exported = key.export({ type: 'spki', format: 'der' });
    const bytes = Buffer.isBuffer(exported) ? exported : Buffer.from(exported);
    const hex = createHash('sha256').update(bytes).digest('hex').toUpperCase();
    const pairs: string[] = [];
    for (let index = 0; index < hex.length; index += 2) {
      pairs.push(hex.slice(index, index + 2));
    }
    return pairs.join(':');
  }



  /**
   * CMS 签名验证（node:crypto；异常一律视为验证失败）。
   * @param algorithm 签名算法。
   * @param data 签名覆盖的字节。
   * @param key 信任公钥。
   * @param signature 签名字节。
   * @returns 是否验证通过。
   */
  public static verifySignature(
    algorithm: Rfc3161SignatureAlgorithm,
    data: Buffer,
    key: KeyObject,
    signature: Buffer,
  ): boolean {
    try {
      return cryptoVerify(algorithm.hash, data, key, signature);
    } catch {
      return false;
    }
  }
}

