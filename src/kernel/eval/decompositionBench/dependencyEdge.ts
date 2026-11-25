
/** 依赖边：`to` 依赖 `from`，因此 `from` 必须排在 `to` 之前。 */
export interface DependencyEdge {
  /** 前置步骤 id。 */
  readonly from: string;
  /** 后继步骤 id。 */
  readonly to: string;
}
