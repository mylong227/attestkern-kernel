import { ContextPrefixMeter } from '../../util/contextPrefixMeter.ts';
import { ModelRequestFingerprint } from '../modelRequestFingerprint.ts';
import { TurnFailureLedger } from '../turnFailureLedger.ts';
import type { ToolPlanState } from "./sessionScopedState/toolPlanState.ts";
export type { ToolPlanState } from "./sessionScopedState/toolPlanState.ts";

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
  /**
   * 请求 prompt 稳定指纹（阶段 2 步骤 3）：前缀增量缓存从进程级 static slots 迁到本会话实例，
   * 同一会话跨回合共享；不同会话/不同 Runtime 天然隔离，测试不再靠全局 reset。
   */
  public readonly requestFingerprint = new ModelRequestFingerprint();
  /** 仅同一会话续跑时比较上轮验证失败，关闭或淘汰会话时随状态释放。 */
  public readonly failureLedger = new TurnFailureLedger();
  /** 工具暴露稳定集（跨回合 only-grow）。 */
  public readonly toolPlan: ToolPlanState = { orderedVisible: [] };
}
