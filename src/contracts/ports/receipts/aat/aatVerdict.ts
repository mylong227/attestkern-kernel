import type { AatProblem } from "./aatProblem.ts";

/** 复核结论。 */
export interface AatVerdict {
  readonly ok: boolean;
  readonly problems: readonly AatProblem[];
  /** 会话级锚（最后一条记录里的 `session_hash`；无关闭记录时按记录数组重算）。 */
  readonly sessionHash: string;
}
