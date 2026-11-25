import type { TurnOutcome } from "../turnRunner.ts";

/** 回合主体的结果面（persisted 口径 = 最终数据是否完整落盘）。 */
export interface SessionTurnFinish {
  readonly outcome: TurnOutcome;
  readonly persistenceError: string | undefined;
}
