import type { AuditBundleProblem } from "./auditBundleProblem.ts";

/** 复核结论。 */
export interface AuditBundleVerdict {
  /**
   * 结构/链/验签是否全部通过。
   *
   * 2026-11-08 审计 P1：空包恒 false（EMPTY_BUNDLE）；`COMMITMENT_UNVERIFIED` 属非结构层，
   * 不影响 ok——「ok:true 且 signatureChecked:false」表示**结构自洽但未证明未被篡改**。
   */
  readonly ok: boolean;
  readonly problems: readonly AuditBundleProblem[];
  /**
   * 签名材料是否**全部被检查且通过**（2026-11-08 审计 P1）。
   *
   * 无任何签名材料时恒 false——没查过绝不说成查过；有签名但缺信任根时由
   * `UNPROVEN_ORIGIN` 把整包判失败。
   */
  readonly signatureChecked?: boolean;
  /** 是否用调用方带外承诺核对过收据/事件（2026-11-08 审计 P1；无承诺时 false）。 */
  readonly commitmentChecked?: boolean;
}
