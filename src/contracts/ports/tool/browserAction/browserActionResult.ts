
/** 动作结果。 */
export interface BrowserActionResult {
  /** 是否成功执行（选择器不存在等可恢复失败为 false + 可读原因）。 */
  readonly ok: boolean;
  /** 给模型看的结果文本（短、可行动）。 */
  readonly output: string;
}
