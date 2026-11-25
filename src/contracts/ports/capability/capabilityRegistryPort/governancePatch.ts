import type { IsolationLevel } from "../isolationLevel.ts";
import type { TrustTier } from "../trustTier.ts";

/** 治理状态补丁（只允许收紧；`state` 可转到任何合法状态）。 */
export interface GovernancePatch {
  /** 目标信任档（只可更严）。 */
  readonly trustTier?: TrustTier | undefined;
  /** 目标隔离档（只可更严）。 */
  readonly isolation?: IsolationLevel | undefined;
  /** 目标生命周期状态。 */
  readonly state?: 'active' | 'frozen' | 'revoked' | undefined;
}
