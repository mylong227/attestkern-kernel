import type { IsolationLevel } from "../isolationLevel.ts";
import type { TrustTier } from "../trustTier.ts";

/** 治理状态（信任档 / 隔离档 / 生命周期 / 台账锚点）。 */
export interface CapabilityGovernance {
  /** 信任档（谁签的字）。 */
  readonly trustTier: TrustTier;
  /** 隔离档（跑在哪）。 */
  readonly isolation: IsolationLevel;
  /** 生命周期状态。 */
  readonly state: 'active' | 'frozen' | 'revoked';
  /** 最近一次状态变化对应的台账序号（未入账为 undefined）。 */
  readonly ledgerSeq: number | undefined;
}
