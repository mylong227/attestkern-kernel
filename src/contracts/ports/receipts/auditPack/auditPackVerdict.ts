import type { ReceiptProblem } from "./receiptProblem.ts";
import type { ReceiptVerdict } from "./receiptVerdict.ts";

/** 整包复核结论。 */
export interface AuditPackVerdict {
  /** 结构/链/形状是否全部通过（空包恒 false）；验签与锚定属 `compliant` 档，不得混读。 */
  readonly ok: boolean;
  readonly receiptCount: number;
  /**
   * 包级合规（全部 chainOk 且全部 `anchored` 且签名全部被检查且有效）。
   *
   * `anchored` 只认「imprint 匹配 + CMS 签名在调用方 TSA 信任输入下验证通过」；
   * 没有信任输入时锚定只能标 `ANCHOR_UNTRUSTED`，因此 `compliant` 为 false——
   * 「令牌包含哈希」或「令牌可解析」都不能冒充外部锚定。
   */
  readonly compliant: boolean;
  readonly signatureChecked: boolean;
  readonly problems: readonly ReceiptProblem[];
  readonly verdicts: readonly ReceiptVerdict[];
}
