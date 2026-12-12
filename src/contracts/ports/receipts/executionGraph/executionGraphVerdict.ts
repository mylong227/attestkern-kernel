import type { ExecutionGraphProblem } from "./executionGraphProblem.ts";

/**
 * 图复核结论。
 *
 * R4/p02-4：补 `signatureChecked` 轴——回执域其余四个交付物（auditPack / auditBundle /
 * disclosurePack / executionCertificate）都用它把「没查」与「查过」分开；旧图 verdict 只有
 * 一个 `ok`，「图未验签」与「验过且有效」共用同一个 true，消费者会把结构自洽误读成
 * 来源已证明（图签名是防事后增删节点/边的唯一手段，占比很重的安全假设）。
 */
export interface ExecutionGraphVerdict {
  /** 结构与签名是否全部通过（`ok:true` **只**代表这里列出的检查全过，不代表来源已证明）。 */
  readonly ok: boolean;
  /**
   * 图签名是否**真的被检查过**：有签名信封且复核方信任根含对应 `kid`。
   *
   * 未签名图 / 复核方没给信任根时恒 false——「没查」绝不说成「查过」；有签名但缺信任根时
   * 同时由 `UNPROVEN_ORIGIN` 把 `ok` 判失败（来源未证明 ≠ 通过）。
   */
  readonly signatureChecked: boolean;
  readonly problems: readonly ExecutionGraphProblem[];
}
