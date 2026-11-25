import type { PromotionLedgerEntry } from "../../../contracts/ports/runtime/evolution.ts";

/** 一项资产的系谱。 */
export interface ProvenanceAsset {
  /** 资产名（技能/模板名）。 */
  readonly name: string;
  /** 来源判定：有台账依据 = `ledger-promotion`；查无依据 = `unproven`（**如实标注**）。 */
  readonly origin: 'ledger-promotion' | 'unproven';
  /** 晋升来源（`twist:a+b` / `pack:…` 等；仅 `ledger-promotion` 有）。 */
  readonly source?: string | undefined;
  /** **由哪个失败签名演化而来**（调用方按资产名映射传入；缺失即不写）。 */
  readonly failureSignature?: string | undefined;
  /** 门禁裁决记录（人类可读：晋升条目 + 其前最近快照锚点）。 */
  readonly verdicts: readonly string[];
  /** 可重算证据（台账条目原文 + 当时的哈希）。 */
  readonly evidence?: { readonly entry: PromotionLedgerEntry; readonly hash: string } | undefined;
  /** 查无依据时的可读原因（`unproven` 必有）。 */
  readonly unprovenReason?: string | undefined;
}
