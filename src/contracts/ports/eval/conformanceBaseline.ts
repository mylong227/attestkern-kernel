/**
 * conformance 基线：预期失败的检查项集合 + 要求集摘要（协议版本锚）。
 *
 *  borrowed from MCP conformance 的 expected-failures 基线范式：**预期失败的项若通过也判红**，
 *  强制显式更新基线——防止「基线腐化」把回归或协议演进悄悄吞掉。
 */
export interface ConformanceBaseline {
  /** 基线的要求集版本（如 `2026-07-28`）；变更需显式复核。 */
  readonly requirementSet: string;
  /** 要求集内容的 SHA-256（协议行为定义哈希；变即需重新基线）。 */
  readonly requirementsHash: string;
  /** 预期失败的检查项 id（有序、去重）。 */
  readonly expectedFailures: readonly string[];
  /** 冻结要求集各必需场景的计分 ID，重复项保留出现次数。 */
  readonly requiredChecks?: Readonly<Record<string, readonly string[]>> | undefined;
  /** 基线说明（人可读；不参与判据）。 */
  readonly note?: string | undefined;
}
