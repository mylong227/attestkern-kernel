/** 一次技能预授权命中的归因（技能名 + 命中的 `allowed-tools` 条目原文）。 */
export interface SkillPreapprovalGrant {
  /** 放行归属的技能名（审计可查）。 */
  readonly skillName: string;
  /** 命中的条目原文：`<toolName>` 或 `<toolName>:<glob>`（审计需回答「凭哪一条」）。 */
  readonly entry: string;
}
