
import type { ToolResourceGateStats } from "./toolResourceGatePort/toolResourceGateStats.ts";
export type { ToolResourceGateStats } from "./toolResourceGatePort/toolResourceGateStats.ts";

/** 资源域闸端口（组合根持有进程级单例，全会话共享锁表）。 */
export interface ToolResourceGatePort {
  /** 适配器标识。 */
  readonly name: string;
  /**
   * 按工具声明的资源域获取锁（同 domain 多条绑定只取最严 mode；多域按名字典序获取，防 ABBA 死锁）。
   *
   * 等待是**有界**的（实现侧默认上限 + 可注入）：超时以结构化 `LockError('timeout')` 拒绝，
   * 绝不让调用方无限挂住；已获取的域会回滚释放。
   * @param toolName 工具名。
   * @param sessionId 发起会话（观测归因用；互斥是跨会话的）。
   * @param signal 会话取消信号（等待期生效）。
   * @returns 幂等释放函数；无可声明域或闸关闭时为空释放函数。
   * @throws LockError 等待被取消（`aborted`）或超过等待上限（`timeout`）时拒绝。
   */
  acquire(
    toolName: string,
    sessionId: string,
    signal?: AbortSignal | undefined,
  ): Promise<() => void>;
  /**
   * 观测快照（诊断用；不改变状态）。
   * @returns 锁表计数。
   */
  stats(): ToolResourceGateStats;
}
