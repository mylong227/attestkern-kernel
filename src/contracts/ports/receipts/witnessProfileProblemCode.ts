/** 见证 profile 封顶的机读原因码。 */
export type WitnessProfileProblemCode =
  /** 输入非法（candidate / profile 非枚举值），已按 fail-closed 处理。 */
  | 'INVALID_INPUT'
  /** quorum 阈值 2k−n>f 不成立，witnessed 不可信。 */
  | 'QUORUM_UNSAFE'
  /** strict 档缺独立外部时间锚，witnessed 被封顶。 */
  | 'STRICT_REQUIRES_EXTERNAL_ANCHOR'
  /** balanced 档缺外部锚但保留 witnessed：显式标注，供消费方降级。 */
  | 'BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR';
