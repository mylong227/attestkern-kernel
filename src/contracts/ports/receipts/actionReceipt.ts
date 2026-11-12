/**
 * 回执信封契约：`{ payload, signature, anchors }` 三键信封（对齐草案信封形态）。
 *
 * 诚实语义（继承 provenanceIssuer 的纪律，见 AUDIT §4.6）：
 *  - **不得自称已验证**：无信任根时 `signature` 为 `null`（不是编一个假签名），
 *    复核方读到 `null` 输出 `signatureChecked: false`——「没查」绝不说成「查过」；
 *  - **不得缺少锚定而报合规**：无 anchor 时 `anchors` 为空数组，复核器把该回执
 *    判为 `anchored:false`，不满足合规档（合规档要求锚定必填）。
 */
import type { ReceiptPayload } from './receiptPayload.ts';

/** 签名块（有信任根时才存在）。 */
export interface ReceiptSignature {
  /** 签名算法：EdDSA（Ed25519）或 ES256（P-256）。 */
  readonly alg: 'EdDSA' | 'ES256';
  /** 密钥标识（信任根里查 kid 得公钥）。 */
  readonly kid: string;
  /** 覆盖 `payload` 的签名值（base64url，输入 = utf8(JCS(payload))）。 */
  readonly value: string;
}

/** 外部时间戳锚定。 */
export interface ReceiptAnchor {
  /** RFC 3161 TSA 令牌或 OpenTimestamps 收据。 */
  readonly kind: 'rfc3161' | 'ots';
  /** 锚定时刻（ISO 8601，TSA 响应到达时间）。 */
  readonly anchoredAt: string;
  /** 原始令牌（base64；离线复核时本地校验令牌内嵌哈希）。 */
  readonly token: string;
  /**
   * TSA 请求 nonce（hex；2026-11-12 M52 起新锚携带）。复核器据此回验令牌内嵌 nonce
   * ——请求/响应绑定闭环（防旧令牌重放/替换）。旧锚缺省：复核跳过并如实标记。
   */
  readonly nonce?: string | undefined;
}

/** 回执信封。 */
export interface ActionReceipt {
  readonly payload: ReceiptPayload;
  /** 有信任根（注入了 signer）才非 null；null = 未签名（如实）。 */
  readonly signature: ReceiptSignature | null;
  /** 可为空：无锚定服务时为空数组（如实），复核判 anchored:false。 */
  readonly anchors: readonly ReceiptAnchor[];
}
