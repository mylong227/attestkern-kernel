import type { AnchorVerificationStatus, ReceiptProblem } from "../../../contracts/ports/receipts/auditPack.ts";

/** 单条回执内所有 anchor 的合并结论（私有，不进入契约面）。 */
export interface AnchorOutcome {
  /** 是否全部锚都已验证（`anchored` 的唯一来源）。 */
  readonly verified: boolean;
  /** 是否全部锚的 imprint 都等于本回执载荷摘要（真实重算）。 */
  readonly containsDigest: boolean;
  /** 聚合状态（全 verified 才 verified，否则取首个未证明状态）。 */
  readonly status: AnchorVerificationStatus;
  /** 首个可读的 genTime（未解析到为 undefined）。 */
  readonly genTime: string | undefined;
  /** 首个可读的签名者指纹（无 TSA 信任输入为 undefined）。 */
  readonly signerFingerprint: string | undefined;
  /** 锚定问题（含 `ANCHOR_VERIFIED` 这类的正面记录）。 */
  readonly problems: readonly ReceiptProblem[];
  /** 未证明声明（`anchor:*`）。 */
  readonly unproven: readonly string[];
}
