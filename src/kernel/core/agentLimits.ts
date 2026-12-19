import { RuntimeFlags } from './runtimeFlags.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';

/**
 * Agent 的运维级输出上限解析（`ATTESTKERN_MAX_OUTPUT_TOKENS`）。
 *
 * 单独成类是为了让 `Agent` 不继续膨胀（上帝类门禁）；该旋钮属**运维/成本**，
 * 不进入用户配置 schema 与 fail-closed 校验面（与 `ATTESTKERN_LOOP_SOFT_MS` 同先例）。
 *
 * 阶段 1 / M1：所有方法接受可选的 `flags`（组合根注入的启动期快照）。生产路径由
 * `AgentStepAssembler` 传 `runtime.flags`，不再在每回合重读 env；缺省时为兼容直接调用
 * 的测试夹具回退到当前 env（生产路径永远走注入分支）。
 */
export class AgentLimits {
  /**
   * 解析单次响应输出上限。
   * @param flags 组合根注入的旋钮快照（可选）。
   * @returns 正整数 token 上限；未配置/非法/<=0 时为 undefined。
   */
  public static maxOutputTokens(flags?: RuntimeFlagsPort): number | undefined {
    return RuntimeFlags.resolve(flags).maxOutputTokens;
  }

  /**
   * 回合 token 硬预算：config 优先，env 兜底；非法/未设 ⇒ 0（关闭）。
   * @param configured `config.turnTokenBudget`。
   * @param flags 组合根注入的旋钮快照（可选）。
   * @returns 正整数上限；0 = 未启用。
   */
  public static tokenBudget(configured: number | undefined, flags?: RuntimeFlagsPort): number {
    if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
      return Math.floor(configured);
    }
    return RuntimeFlags.resolve(flags).turnTokenBudget;
  }

  /**
   * 回合 token 软预算：硬预算 >0 时取 80%；否则 env，再否则 5,000,000。
   * @param configured `config.turnTokenBudget`。
   * @param flags 组合根注入的旋钮快照（可选）。
   * @returns 软预算（0 = 关闭）。
   */
  public static softTokenBudget(configured: number | undefined, flags?: RuntimeFlagsPort): number {
    const resolved = RuntimeFlags.resolve(flags);
    const hard = AgentLimits.tokenBudget(configured, resolved);
    if (hard > 0) return Math.max(1, Math.floor(hard * 0.8));
    return resolved.softTokenBudget ?? 5_000_000;
  }
}
