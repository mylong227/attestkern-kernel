/** Durable 恢复裁决的机读原因码。 */
export type DurableResumeProblemCode =
  /** 版本不一致且未声明兼容。 */
  | 'VERSION_INCOMPATIBLE'
  /** 存在 state=unknown 的 effect（有意图无结果且不可安全重试）。 */
  | 'EFFECT_AMBIGUOUS'
  /** 单元未宣告完成。 */
  | 'UNIT_INCOMPLETE'
  /** 输入形状非法（重复 unitId / 重复 effectId / 空字段）。 */
  | 'INVALID_INPUT';
