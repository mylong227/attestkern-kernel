import type { CapabilityRecord } from "../../../capability/capabilityRecord.ts";
import type { RewardVerdict } from "../rewardVerdict.ts";

/** 评估器端口：把一件资产量成一个判据明细。 */
export interface EvaluatorPort {
  /**
   * 评估一件资产。
   * @param record 资产实例（其 `schemaKind` 决定度量口径）
   * @returns 判据明细（fail-closed：任何「量不出来」的情形都是 `verifiable: false`）
   */
  evaluate(record: CapabilityRecord): Promise<RewardVerdict>;
}
