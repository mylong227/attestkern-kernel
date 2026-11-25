import type { DisclosurePackProblem } from "./disclosurePackProblem.ts";

/** 复核结论。 */
export interface DisclosurePackVerdict {
  readonly ok: boolean;
  readonly problems: readonly DisclosurePackProblem[];
  /**
   * 整包签名是否被实际验证（2026-11-13 二轮审查：诚实标记——无签名或无信任根时为
   * false，ok:true 只代表结构复核通过，不得当作密码学证据引用）。
   */
  readonly signatureChecked: boolean;
}
