import type { DelegationToken } from '../../../contracts/ports/runtime/delegation.ts';
import { DelegationChain } from '../../security/delegationChain.ts';

/**
 * 工具层委托 scope 判定（从 `StepToolExecutor` 抽出，控制类行数与方法行数预算）。
 *
 * 只回答「这个工具名是否被 token 的 authority.scopes 覆盖」；不做签名/衰减复核
 * （那发生在签发/链复核时）。
 */
export class StepDelegationGate {
  private constructor() {}

  /**
   * 计算拒绝码。
   * @param token 当前委托令牌（缺省不约束）。
   * @param toolName 工具名。
   * @returns 拒绝码；允许时为 undefined。
   */
  public static denialOf(token: DelegationToken | undefined, toolName: string): string | undefined {
    if (token === undefined) return undefined;
    return DelegationChain.subsetOf([toolName], token.authority.scopes)
      ? undefined
      : 'tool.delegation.denied';
  }
}
