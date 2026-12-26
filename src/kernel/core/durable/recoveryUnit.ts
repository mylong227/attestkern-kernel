/**
 * 可恢复的最小工作单元（B+ 方案 P2「recovery unit 写入语义」）。
 *
 * durable execution 的恢复粒度不是「整段 agent 代码」，而是明确边界的工作单元：
 * 一个 unit 有稳定 id、开始/完成标记与关联 checkpoint。语义显式化后，resume 以 unit 为单位
 * 判定，而不是猜测整段会话该不该重跑。
 */
export interface RecoveryUnit {
  /** 稳定单元 id（跨进程不变）。 */
  readonly unitId: string;
  /** 该单元是否已宣告完成（completed 边界已落盘）。 */
  readonly completed: boolean;
  /** 关联的 checkpoint label（可缺省；无 checkpoint 时仍需靠 effect 对账）。 */
  readonly checkpointLabel?: string | undefined;
  /** 单元内 effect 的 id 列表（用于定位歧义）。 */
  readonly effectIds: readonly string[];
}
