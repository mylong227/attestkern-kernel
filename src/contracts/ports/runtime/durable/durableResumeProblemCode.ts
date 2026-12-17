/** Durable 恢复裁决的机读原因码。 */
export type DurableResumeProblemCode =
  /** 版本不一致且未声明兼容。 */
  | 'VERSION_INCOMPATIBLE'
  /** 存在 state=unknown 的 effect（有意图无结果且不可安全重试）。 */
  | 'EFFECT_AMBIGUOUS'
  /** 单元未宣告完成。 */
  | 'UNIT_INCOMPLETE'
  /** 输入形状非法（重复 unitId / 重复 effectId / 空字段）。 */
  | 'INVALID_INPUT'
  /** unit.effectIds 中有 effect 未出现在对账列表（覆盖不完整）。 */
  | 'RECOVERY_UNIT_EFFECT_MISSING'
  /** 对账列表含不属于该 recovery unit 的 effect。 */
  | 'RECOVERY_UNIT_EFFECT_UNKNOWN';
