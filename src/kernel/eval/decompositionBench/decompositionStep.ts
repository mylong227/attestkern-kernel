
/** 计划中的一步（`id` 是规格 key 的唯一匹配锚点）。 */
export interface DecompositionStep {
  /** 步骤 id（规格 `requiredKeys` 按此精确匹配）。 */
  readonly id: string;
  /** 人读标题（不参与评分，便于夹具/回执阅读）。 */
  readonly title: string;
  /** 本步声明的前置依赖 id（可不写；写了就必须能在计划内解析）。 */
  readonly dependsOn?: readonly string[] | undefined;
}
