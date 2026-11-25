import { type SessionRunEntry } from "../sessionRunTable.ts";
import type { TurnRunner } from "../turnRunner.ts";

/** 会话资源登记结果：登记项 + 回合执行器延迟绑定器。 */
export interface AgentSessionOpen {
  /** 本回合的取消令牌 / 持久化器 / 回卷器 / 内存事件读取器。 */
  readonly entry: SessionRunEntry;
  /**
   * 绑定当前回合的 `TurnRunner`（回卷后需重新对齐压缩游标；登记发生在构建之前，故延迟）。
   * @param runner 当前回合执行器。
   * @returns 无返回值。
   */
  bindRunner(runner: TurnRunner): void;
}
