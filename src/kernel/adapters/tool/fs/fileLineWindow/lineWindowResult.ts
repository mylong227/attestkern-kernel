
/** 取行结果。 */
export interface LineWindowResult {
  /** 渲染后的文本（含行号前缀，若启用）。 */
  readonly text: string;
  /** 实际起始行（1 起）。 */
  readonly startLine: number;
  /** 实际结束行（1 起；空窗口时为 `startLine - 1`）。 */
  readonly endLine: number;
  /** 文件总行数（空文件为 0）。 */
  readonly totalLines: number;
  /** 之后是否还有未返回的行。 */
  readonly truncated: boolean;
  /** 请求的起始行是否已越过文件末尾。 */
  readonly pastEnd: boolean;
}
