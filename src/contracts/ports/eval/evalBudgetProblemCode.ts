/** 多模型评测预算准入的机读原因码。 */
export type EvalBudgetProblemCode =
  /** 输入形状非法（缺字段/非对象/类型错），已按 fail-closed 归一。 */
  | 'INVALID_INPUT'
  /** 请求档位非 smoke/release，归一为最保守 smoke。 */
  | 'UNKNOWN_PROFILE'
  /** k 非正整数，归一为 1。 */
  | 'INVALID_K'
  /** 发布前档 k<5，不足以支撑可靠性判定。 */
  | 'K_BELOW_FIVE'
  /** 发布前档模型数<2，不构成多模型评测。 */
  | 'SINGLE_MODEL'
  /** 模型评测凭据未获批（外部条件未就绪）。 */
  | 'CREDENTIALS_NOT_APPROVED'
  /** 评测预算未获批（外部条件未就绪）。 */
  | 'BUDGET_NOT_APPROVED'
  /** 候选花费超出获批预算。 */
  | 'COST_BUDGET_EXCEEDED'
  /** held-out 私有集摘要缺失或与公开集相同（防过拟合/复用）。 */
  | 'HELD_OUT_INVALID'
  /** 容器摘要非法（非 64 位小写 hex），可复现性证据不可用。 */
  | 'INVALID_CONTAINER_DIGEST';
