
/** 模板步骤（声明式：动作 + 依赖 + 产出）。 */
export interface WorkflowStep {
  /** 步骤名（模板内唯一）。 */
  readonly name: string;
  /** 该步做什么（单行描述，供执行体解析）。 */
  readonly action: string;
  /** 前置依赖：所需的外部输入名或前序步骤的产出名。 */
  readonly requires: readonly string[];
  /** 本步产出（名字列表，可为空）。 */
  readonly produces: readonly string[];
}
