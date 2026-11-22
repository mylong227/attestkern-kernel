import { ContextPrefixMeter } from '../../context/contextPrefixMeter.ts';

/**
 * 工具暴露稳定集（M93 monotonic 模式）：跨回合只增，保证工具 schema 字节稳定。
 *
 * 字段可变：`StepContextBuilder` 命中后整体替换数组（保留引用，不重建对象）。
 */
export interface ToolPlanState {
  /** 已对模型可见的工具名（有序）。 */
  orderedVisible: string[];
}

/**
 * 会话级状态（跨回合驻留）。
 *
 * 2026-11-22 收敛：这些状态此前寄存在 `SessionSlotRegistry` 的**静态 WeakMap** 里
 * （按 runtime 作用域 + sessionId 分桶，靠 LRU 驱逐）。那是「没有会话聚合根」的补丁：
 * 状态不属于任何对象、生命周期不可见、测试装配还要共享桶。
 *
 * 现在状态属于 `SessionScopedState`，由 `SessionStateStore`（Agent 实例持有）按 sessionId
 * 管理；Runtime 之间天然隔离，Agent 释放即整体回收，不再有进程级静态可变状态。
 */
export class SessionScopedState {
  /** 相邻请求前缀复用率计量器（跨回合复用同一实例）。 */
  public readonly prefixMeter = new ContextPrefixMeter();
  /** 工具暴露稳定集（跨回合 only-grow）。 */
  public readonly toolPlan: ToolPlanState = { orderedVisible: [] };
}
