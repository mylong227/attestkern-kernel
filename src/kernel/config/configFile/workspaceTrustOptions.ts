import type { WorkspaceTrustDecision } from "../../../contracts/ports/config/workspaceTrust.ts";

/** 工作区信任选项（只在生产入口传入；缺省不改变既有库/测试行为）。 */
export interface WorkspaceTrustOptions {
  /** 是否本次显式授权（`--trust-workspace`）。 */
  readonly grant: boolean;
  /** 用户级根目录（测试注入）。 */
  readonly userHomedir?: string | undefined;
  /** 决策回调（CLI 用它打印发现式清单）。 */
  readonly onDecision?: ((decision: WorkspaceTrustDecision) => void) | undefined;
}
