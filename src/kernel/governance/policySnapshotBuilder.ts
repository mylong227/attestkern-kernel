import type {
PolicyRuleRef,
PolicySnapshot,
} from '../../contracts/ports/runtime/policySnapshot.ts';
import { CanonicalOrder } from '../../foundation/canonicalOrder.ts';
import { PolicyOrigin } from '../../foundation/policyOrigin.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { BuildPolicySnapshotInput } from '../../contracts/ports/governance/buildPolicySnapshotInput.ts';
export type { BuildPolicySnapshotInput } from '../../contracts/ports/governance/buildPolicySnapshotInput.ts';

/**
 * 策略快照构建器（纯静态、无 IO、确定性）。
 *
 * 同一输入恒得同一 `snapshotHash`；规则按 `ruleId` 排序，避免注册/遍历顺序影响哈希。
 * 规则内容变化时 `digest` 变化；`ruleVersion` 固定为 `'1'`，由 digest 承担内容身份
 * （AAT 的 `rule_version` 因此不会在未改内容时漂移）。
 */
export class PolicySnapshotBuilder {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 构建快照。
   * @param input 策略事实（全部可 JSON 序列化）。
   * @returns 不可变快照。
   */
  public static build(input: BuildPolicySnapshotInput): PolicySnapshot {
    const origin = PolicyOrigin.normalized(input.origin);
    if (input.origin !== undefined && !origin) throw new AttestError(ErrorCode.CONFIG_ERROR, '策略来源不合法');
    const tools = [...new Set(input.tools)].sort();
    const roles = Object.keys(input.rbac.roles ?? {})
      .sort()
      .map((name) => ({ name, spec: input.rbac.roles?.[name] }));
    const rules: PolicyRuleRef[] = [
      PolicySnapshotBuilder.rule('approval', input.approval),
      PolicySnapshotBuilder.rule('sandbox', input.sandbox),
      PolicySnapshotBuilder.rule('rbac', {
        enabled: input.rbac.enabled,
        role: input.rbac.role ?? '',
        roles,
      }),
      PolicySnapshotBuilder.rule('prompt_injection_guard', input.promptInjectionGuard),
      PolicySnapshotBuilder.rule('provenance_guard', input.provenanceGuard),
      PolicySnapshotBuilder.rule('intent_policy', input.intentPolicy),
      PolicySnapshotBuilder.rule('self_verify', input.selfVerify ? 'on' : 'off'),
      PolicySnapshotBuilder.rule('memory_trust', input.memoryTrustedOnly ? 'trusted-only' : 'all'),
      PolicySnapshotBuilder.rule('plan_mode', input.planMode ? 'on' : 'off'),
      PolicySnapshotBuilder.rule('tool_exposure', { mode: input.exposureMode, tools }),
      ...(origin ? [PolicySnapshotBuilder.rule('policy_origin', origin)] : []),
    ].sort((left, right) => CanonicalOrder.compare(left.ruleId, right.ruleId));
    return {
      schemaVersion: 1,
      ...(origin && { origin }),
      rules,
      snapshotHash: PolicyOrigin.digest(rules),
    };
  }

  /** 离线核对原始 v1 规则和来源绑定。旧格式不推断组织来源。 */
  public static originOf(snapshot: PolicySnapshot): NonNullable<PolicySnapshot['origin']> | 'unknown' {
    const origin = PolicyOrigin.ofSnapshot(snapshot);
    if (!origin) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '策略发布身份与快照不匹配');
    return origin;
  }

  /**
   * 构造一条规则摘要。
   * @param ruleId 规则标识。
   * @param value 规则内容（JSON 值）。
   * @returns 规则摘要。
   */
  private static rule(ruleId: string, value: unknown): PolicyRuleRef {
    return {
      ruleId,
      ruleVersion: '1',
      digest: PolicyOrigin.digest(value),
    };
  }

}
