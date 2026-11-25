
/**
 * @beta
 * 自主目标循环结果。
 */
export interface GoalResult {
  /** 原始目标。 */
  readonly goal: string;
  /** 是否在预算内达成。 */
  readonly achieved: boolean;
  /** 实际执行的迭代次数。 */
  readonly iterations: number;
  /** 主会话 ID（跨迭代复用同一会话，模型拥有完整上下文）。 */
  readonly sessionId: string;
  /** 末轮模型产出文本。 */
  readonly finalText?: string | undefined;
  /** 终止原因（达成 / 达迭代上限 / 异常）。 */
  readonly reason: string;
}
