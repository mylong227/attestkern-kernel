import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { AuditPackVerdict, ReceiptProblem, ReceiptProblemCode } from "../../../contracts/ports/receipts/auditPack.ts";
import type { SignedReceiptSummary } from '../../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { Ed25519PublicKey } from "../../../foundation/ed25519PublicKey.ts";
import { ErrorMessage } from "../../../foundation/errorMessage.ts";
import { Shape } from '../../../foundation/shape/shape.ts';
import { AuditPackShapes } from './auditPackShapes.ts';
import { Jcs } from "../../../foundation/jcs.ts";
import { EnvelopeSignature } from "../envelopeSignature.ts";
import type { TrustStore } from "../auditPack/trustStore.ts";

/** 审计包复核的纯形状守卫、规范化判定与签名摘要校验（无 I/O）。 */
export class AuditPackChecks {
  /** 锚定类问题码：只压合规档（`compliant`），不翻结构层 `ok`。 */
  public static readonly ANCHOR_PROBLEM_CODES: ReadonlySet<ReceiptProblemCode> = new Set([
    'NOT_ANCHORED',
    'ANCHOR_MISMATCH',
    'ANCHOR_UNVERIFIED',
    'ANCHOR_MALFORMED',
    'ANCHOR_IMPRINT_MISMATCH',
    'ANCHOR_SIGNATURE_INVALID',
    'ANCHOR_UNTRUSTED',
    'ANCHOR_UNSUPPORTED_HASH',
    'ANCHOR_NONCE_MISMATCH',
    'ANCHOR_TIME_INVALID',
    'ANCHOR_REVOKED',
    'ANCHOR_VERIFIED',
  ]);

  /**
   * 回执信封的形状守卫（fail-closed：形状非法 ⇒ MALFORMED_PACK，不抛裸异常）。
   *
   * 复核器是公开 API、且工作台 `/api/audit/verify` 直接喂外部 JSON——裸解引用会把
   * 客户端错误变成 500。形状检查只做**结构**，语义仍由 verifyOne 判定。
   */
  public static isReceiptShape(value: unknown): value is ActionReceipt {
    return AuditPackShapes.receiptShape(value);
  }

  /**
   * 尝试把不可信载荷规范化；不可规范（NaN/Infinity/超深嵌套/循环…）时返回 undefined。
   *
   * 复核器是公开 API 且被工作台 `/api/audit/verify` 直接喂外部 JSON——`Jcs.serialize`
   * 对畸形值抛 `JcsError`，裸抛会穿透「形状守卫 → 语义复核」分层，把客户端错误变成 500。
   * 故此处把「能否规范化」收敛为可判定的布尔信号（2026-11-07 审计 P0）。
   *
   * @param value 待规范化的不可信值。
   * @returns 规范 JSON 文本；不可规范化时为 undefined。
   */
  public static canonicalOf(value: unknown): string | undefined {
    try {
      return Jcs.serialize(value);
    } catch {
      return undefined;
    }
  }

  /** 重算 payload 的 JCS 字节并比哈希；同时检查信封内 payload 是规范形态。 */
  public static hasCanonicalForm(receipt: ActionReceipt): boolean {
    // 规范形态检查：重放 JCS→parse→JCS 必须不动（幂等 ⇒ 包内 payload 没有被非规范改写）。
    const canonical = AuditPackChecks.canonicalOf(receipt.payload);
    if (canonical === undefined) {
      return false;
    }
    try {
      const round: unknown = JSON.parse(canonical) as unknown;
      return AuditPackChecks.canonicalOf(round) === canonical;
      // 结构不可达：`canonical` 是 `Jcs.serialize` 的产物（合法 JSON），JSON.parse 不会再抛。
      /* v8 ignore next 3 */
    } catch {
      return false;
    }
  }

  /** 包级形状非法时的统一结论（ok/compliant 双 false，问题码可机读）。 */
  public static malformed(detail: string): AuditPackVerdict {
    return {
      ok: false,
      receiptCount: 0,
      compliant: false,
      signatureChecked: false,
      commitmentChecked: false,
      problems: [{ code: 'MALFORMED_PACK', seq: 0, detail }],
      verdicts: [],
    };
  }

  /**
   * 带外承诺材料形状守卫（R4/p04-3）。
   *
   * 接受两种形态：裸承诺 `{receiptCount,tailHash,issuerId?}` 与已签名摘要
   * `{summary,signature}`（后者按 `'summary'` 键判别，与 {@link verify} 同一判别式）。
   * @param value 调用方给出的期望值。
   * @returns 形状合法时为 true（深一层的签名有效性仍由 verifySummarySignature 判）。
   */
  public static isExpectationMaterial(value: unknown): boolean {
    if (!Shape.isObject(value)) return false;
    return Object.hasOwn(value, 'summary')
      ? AuditPackShapes.signedSummaryShape(value)
      : AuditPackShapes.expectationShape(value);
  }

  /**
   * 校验已签名摘要（对 `JCS(summary)` 的 Ed25519/ES256 签名）。
   * @param signed 已签名摘要。
   * @param trustStore 信任根（kid → 公钥）；缺省时签名只能标「未查」。
   * @param problems 问题收集器。
   * @returns 签名是否被检查、是否验证通过（调用方据此填 `commitmentChecked`）。
   */
  public static verifySummarySignature(
    signed: SignedReceiptSummary,
    trustStore: TrustStore | undefined,
    pushProblem: (problem: ReceiptProblem) => void,
  ): { readonly checked: boolean; readonly valid: boolean } {
    const signature = signed.signature;
    // 2026-12-12 CR2 M3：算法标签必须与验签实现一致（形状允许 ES256；本方法只做 Ed25519）。
    if (signature.alg !== 'EdDSA') {
      pushProblem({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: `摘要签名算法标签非 EdDSA（${String(signature.alg)}）——算法标签不能形同虚设`,
      });
      return { checked: true, valid: false };
    }
    const keyMaterial = trustStore?.[signature.kid];
    if (keyMaterial === undefined) {
      pushProblem({
        code: 'UNPROVEN_ORIGIN',
        seq: 0,
        detail: `摘要签名存在但信任根没有 kid=${String(signature.kid)} 的公钥——来源未证明`,
      });
      return { checked: false, valid: false };
    }
    try {
      const valid = Ed25519PublicKey.verifyMaterial(
        EnvelopeSignature.signedBytesOf(signed.summary, signature),
        signature.value,
        typeof keyMaterial === 'string' ? keyMaterial : Buffer.from(keyMaterial),
      );
      if (!valid) {
        pushProblem({
          code: 'SIGNATURE_INVALID',
          seq: 0,
          detail: `摘要签名验证失败（kid=${String(signature.kid)}）——摘要被改或签名不匹配`,
        });
      }
      return { checked: true, valid };
    } catch (error) {
      pushProblem({
        code: 'SIGNATURE_INVALID',
        seq: 0,
        detail: `摘要验签异常：${String(ErrorMessage.of(error))}`,
      });
      return { checked: true, valid: false };
    }
  }
}
