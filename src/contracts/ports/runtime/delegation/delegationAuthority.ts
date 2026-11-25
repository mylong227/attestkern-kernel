
/**
 * 可衰减委托链（WIMSE delegation-chain 的可实现子集）。
 *
 * 目标：父 Agent 把「一组工具 scope」委托给子 Agent 时，子权限必须 ⊆ 父权限、主体不变、
 * 过期不晚于父、深度不超限；整条链可离线验签。
 *
 * 诚实边界：不是完整 OAuth/WIMSE 实现（无 `par_hash`/DPoP/授权服务器）；token 只覆盖
 * 「本仓内部派生链」的离线可验部分。
 */

/** 委托权限（工具 scope；`*` 与尾部通配由 `DelegationChain` 解释）。 */
export interface DelegationAuthority {
  readonly scopes: readonly string[];
  /** 最大调用次数（可选；子链不得超过父链）。 */
  readonly maxCalls?: number | undefined;
}
