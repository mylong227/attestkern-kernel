import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import type { ReceiptWitnessQuorum } from "./receiptWitnessQuorum.ts";

/** 策略选项。 */
export interface ReceiptPolicyOptions {
  /** 复核基准时刻（缺省 `new Date()`）。 */
  readonly now?: Date | undefined;
  /** 是否要求每条回执都声明 retentionUntil（缺省 false）。 */
  readonly requireRetention?: boolean | undefined;
  /** 期望的 counterparty envelopeHash（给出时逐条比对）。 */
  readonly expectedCounterpartyEnvelopeHash?: string | undefined;
  /** 多见证人 quorum（给出时逐条检查）。 */
  readonly witnessQuorum?: ReceiptWitnessQuorum | undefined;
  /**
   * TSA 信任输入（2026-11-11 审计 P2：此前未透传给 `AuditPacks.verify` 的第四参——
   * 带 RFC 3161 锚定的包 compliant 恒 false，锚定永远停在 `ANCHOR_UNTRUSTED`）。
   * 给出时结构层锚定结论即为真验证结果。
   */
  readonly anchorTrust?: Rfc3161TrustInput | undefined;
}
