/**
 * JCS 信封签名（M18 抽取）：审计包与披露包共用的「对 `JCS(value)` 裸字节签名/验签/摘要」。
 *
 * 为什么收敛成一个类：M16 的整包签名逻辑（sign → base64url / 信任根缺省 ⇒ UNPROVEN_ORIGIN /
 * 验签异常归一为 SIGNATURE_INVALID）在披露包里要原样再来一遍——两份手抄必然漂移。
 * {@link EnvelopeSignature} 用三个静态方法承载同一约定，问题码语义由两边的复核器
 * 各自映射到自己的类型。
 */
import { ErrorMessage } from '../util/errorMessage.ts';
import { createHash } from 'node:crypto';

import type { ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { TrustStore } from './auditPack.ts';
import { Jcs } from './jcs.ts';
import { Ed25519PublicKey } from '../util/ed25519PublicKey.ts';
import type { ReceiptSigner } from './receiptChain.ts';

/** 信封验签结论（结构化，不直接绑某一问题码类型）。 */
export type EnvelopeSignatureVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'UNPROVEN_ORIGIN' | 'SIGNATURE_INVALID'; readonly detail: string };

/** JCS 信封签名约定（纯静态：同一份 sign/verify/digest 语义服务全部审计交付物）。 */
export class EnvelopeSignature {
  private constructor() {}
  /** 对 `JCS(value)` 裸字节签名（与回执/证书/图同一签名约定）。 */
  public static async sign(value: unknown, signer: ReceiptSigner): Promise<ReceiptSignature> {
    const signature = await signer.sign(Buffer.from(Jcs.serialize(value), 'utf8'));
    return {
      alg: signer.alg,
      kid: signer.kid,
      value: Buffer.from(signature).toString('base64url'),
    };
  }

  /**
   * 校验信封签名（对 `JCS(value)`）。
   * 信任根缺 kid ⇒ `UNPROVEN_ORIGIN`（来源未证明，不谎报已验）；不匹配/异常 ⇒ `SIGNATURE_INVALID`。
   */
  public static verify(
    value: unknown,
    signature: ReceiptSignature,
    trustStore: TrustStore | undefined,
  ): EnvelopeSignatureVerdict {
    // 2026-11-12 审计 P2（M52）：alg 标签不能形同虚设——本实现只产 Ed25519；声称
    // ES256 等其它算法的信封字节哪怕恰好能验过，算法声明本身也是被篡改/混淆的面。
    // 与 AuditPacks.verifyOne（2026-11-11 审计 P3）口径对齐，单一真源收口至此。
    if (signature.alg !== 'EdDSA') {
      return {
        ok: false,
        code: 'SIGNATURE_INVALID',
        detail: `签名算法标签 ${String(signature.alg)} 不是 EdDSA——本实现只产 Ed25519，算法声明被改即不可信`,
      };
    }
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      return {
        ok: false,
        code: 'UNPROVEN_ORIGIN',
        detail: `签名存在但信任根没有 kid=${String(signature.kid)} 的公钥——来源未证明`,
      };
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        Jcs.serialize(value),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        return { ok: false, code: 'SIGNATURE_INVALID', detail: `信封签名验证失败（内容被改或签名不匹配）` };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code: 'SIGNATURE_INVALID',
        detail: `信封验签异常：${String(ErrorMessage.of(error))}`,
      };
    }
  }

  /** 信封内容摘要（JCS SHA-256，hex；供公告/外部锚定）。 */
  public static digest(value: unknown): string {
    return createHash('sha256').update(Buffer.from(Jcs.serialize(value), 'utf8')).digest('hex');
  }
}
