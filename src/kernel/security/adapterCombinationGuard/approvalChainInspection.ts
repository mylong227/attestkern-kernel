/** 审批链检视结果：命中放权端口，或停在「未自述的未知叶子」。 */
export interface ApprovalChainInspection {
  /** 链上的放权端口名（行为自述或历史名字口径）。 */
  readonly permissive?: string | undefined;
  /** 既非仓内已知叶子、又未显式声明 `permitsEverything` 的叶子端口名。 */
  readonly undeclared?: string | undefined;
}
