
/** 技能元数据（阶段一发现，不含正文）。 */
export interface SkillMetadata {
  readonly name: string;
  readonly description: string;
  readonly tags?: readonly string[] | undefined;
  readonly trust: 'workspace';
  /** 来源 `SKILL.md` 绝对路径（找不到时为空串）。 */
  readonly file: string;
}
