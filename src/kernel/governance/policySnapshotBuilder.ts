import { createHash } from 'node:crypto';
import type {
PolicyRuleRef,
PolicySnapshot,
} from '../../contracts/ports/runtime/policySnapshot.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { CanonicalOrder } from '../../foundation/canonicalOrder.ts';
import type { BuildPolicySnapshotInput } from "./policySnapshotBuilder/buildPolicySnapshotInput.ts";
export type { BuildPolicySnapshotInput } from "./policySnapshotBuilder/buildPolicySnapshotInput.ts";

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
    ].sort((left, right) => CanonicalOrder.compare(left.ruleId, right.ruleId));
    return {
      schemaVersion: 1,
      rules,
      snapshotHash: PolicySnapshotBuilder.sha256(rules),
    };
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
      digest: PolicySnapshotBuilder.sha256(value),
    };
  }

  /**
   * 对 JSON 值做 JCS SHA-256。
   * @param value JSON 值。
   * @returns 小写十六进制摘要。
   */
  private static sha256(value: unknown): string {
    return createHash('sha256').update(Jcs.serialize(value), 'utf8').digest('hex');
  }
}
