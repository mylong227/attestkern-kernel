
/** 步骤开始行（崩溃恢复的判据：有 start 无 end ⇒ 中断点）。 */
export interface WorkflowStepStartLine {
  /** 行类型判别符。 */
  readonly t: 'step.start';
  readonly inputHash?: string;
  /** 步骤 id。 */
  readonly id: string;
  /** 第几次尝试（从 1 起；续跑会递增，重试事实完整留痕）。 */
  readonly attempt: number;
  /** 写入时刻（ISO）。 */
  readonly at: string;
}
