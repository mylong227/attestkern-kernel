
/**
 * @beta
 * 目标达成判定结果。
 */
export interface GoalCheck {
  /** 是否已完全达成可验证目标。 */
  readonly achieved: boolean;
  /** 模型给出的原始判断文本（用于审计 / 调试）。 */
  readonly raw: string;
}
