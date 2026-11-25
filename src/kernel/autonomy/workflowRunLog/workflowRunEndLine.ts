
/** 运行结束行。 */
export interface WorkflowRunEndLine {
  /** 行类型判别符。 */
  readonly t: 'run.end';
  /** 整体是否成功。 */
  readonly ok: boolean;
  /** 写入时刻（ISO）。 */
  readonly at: string;
}
