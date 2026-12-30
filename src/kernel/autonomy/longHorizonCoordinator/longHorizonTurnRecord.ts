import type { PreCompletionChecklist } from '../preCompletionChecklist.ts';
import { LongHorizonProtocol } from "../longHorizonProtocol.ts";

/** 一轮长时程回合的内存记录（回合结束即释放）。 */
export interface LongHorizonTurnRecord {
  checklist?: PreCompletionChecklist;
  /** 本轮协议实例（完成闸门与收尾共用，保证 verify 结果复用）。 */
  readonly protocol: LongHorizonProtocol;
  /** 本轮的**原始用户提示**（不要用 `lastUserText`：它可能取到 nudge/检查清单）。 */
  readonly prompt: string;
  /** 回合开始时间戳（毫秒）。 */
  readonly startedAt: number;
}
