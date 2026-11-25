
/** 投影层 UI 标签（由宿主注入；浏览器 bundle 不内置任何自然语言文案）。 */
export interface ProjectSessionLabels {
  /** 工具结果缺少 callId 时的占位名。 */
  readonly unknownTool: string;
  /** question 事件的提示文本。 */
  readonly modelQuestion: string;
  /** rollback 事件无 note 时的默认文本。 */
  readonly rollbackDefault: string;
  /** rollback 失败标记。 */
  readonly rollbackFailed: string;
  /** rollback 成功标记。 */
  readonly rollbackSucceeded: string;
}
