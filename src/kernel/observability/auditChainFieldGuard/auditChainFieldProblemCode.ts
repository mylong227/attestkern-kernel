/** 链字段缺失的机读码（R4/p01-4）。 */
export type AuditChainFieldProblemCode =
  /** 记录带了部分链字段但不全（部分剥除/损坏）——读取方必须拒绝。 */
  | 'CHAIN_FIELDS_MISSING'
  /** 记录一个链字段都没有（旧格式，或被整体剥除——文件格式不可自证）。 */
  | 'CHAIN_FIELDS_ABSENT';
