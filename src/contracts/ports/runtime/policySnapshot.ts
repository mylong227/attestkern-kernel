/**
 * 策略快照（Policy Snapshot）：一次会话开始时「哪些规则在生效」的可复核摘要。
 *
 * 为什么需要：`RunManifest` 已记录模型、工具与提示指纹，但回答不了「当时依据哪版审批 /
 * RBAC / 沙箱 / 护栏策略放行」。审计包与 AAT 记录都需要把「决策」绑定到一组可复算的规则；
 * 本类型是该绑定的稳定形状（`snapshotHash` 是 JCS 规则数组的 SHA-256）。
 *
 * 边界：快照只包含**本仓能确定性序列化**的策略事实；端口对象的运行时行为（例如自定义
 * `ApprovalPort` 的内部逻辑）不在快照内，只记录其 `name`。这是诚实边界，不是遗漏。
 */

/** 单条策略规则的摘要（规则标识 + 版本 + 内容哈希）。 */
export interface PolicyRuleRef {
  /** 规则标识（稳定、可读；同一规则跨版本不变）。 */
  readonly ruleId: string;
  /** 规则版本（内容变化必须 bump）。 */
  readonly ruleVersion: string;
  /** 规则内容的 JCS SHA-256（小写十六进制）。 */
  readonly digest: string;
}

/** 一次会话开始时生效的策略快照。 */
export interface PolicySnapshot {
  /** 结构版本；升级字段时 bump。 */
  readonly schemaVersion: 1;
  /** 按 `ruleId` 排序的规则摘要。 */
  readonly rules: readonly PolicyRuleRef[];
  /** `JCS(rules)` 的 SHA-256（小写十六进制）；无规则时也是稳定值。 */
  readonly snapshotHash: string;
}
