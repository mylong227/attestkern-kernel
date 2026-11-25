import { CancellationToken } from "../loop/cancellationToken.ts";

/** 预留槽位：身份令牌 + 本回合取消令牌（2026-11-11 审计 P1：占位期也要可取消）。 */
export interface SessionReservation {
  /** 身份令牌（释放/反登记只认自己）。 */
  readonly token: object;
  /**
   * 本回合的取消令牌。
   *
   * 在**预留**时就创建、由 `open()` 收养：这样 `resume/fork` 在 `await storage.load(...)`
   * 期间按 Stop（或 shutdown）也能取消——旧实现占位期没有令牌，`cancel()` 只查在跑表，
   * 于是加载阶段取消是空操作，回合照常跑完（并把结果当成正常完成）。
   */
  readonly cancel: CancellationToken;
}
