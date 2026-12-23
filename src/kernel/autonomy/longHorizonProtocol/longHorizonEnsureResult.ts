import type { LongHorizonState } from "./longHorizonState.ts";

/** `ensure()` 结果。 */
export interface LongHorizonEnsureResult {
  /** 状态件是否可用（slug 合法且目录可写）。 */
  readonly ok: boolean;
  /** 本次是否新建了 `features.json`。 */
  readonly created: boolean;
  /** 本次是否因损坏而重建（旧文件已备份）。 */
  readonly repaired: boolean;
  /** 失败原因（`ok:false` 时给出）。 */
  readonly reason: string | undefined;
  /** 确保后的状态快照。 */
  readonly state: LongHorizonState;
}
