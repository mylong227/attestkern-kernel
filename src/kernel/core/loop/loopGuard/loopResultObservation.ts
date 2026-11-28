
/** 一步工具结果的观测（`redundant-result` 检测用；只读、不含 callId 以外的内部结构）。 */
export interface LoopResultObservation {
  /** 工具名（用于提示文案与去重键）。 */
  readonly name: string;
  /** 是否成功；失败结果不参与重复判定（失败重试是合法行为）。 */
  readonly ok: boolean;
  /** 结果正文（只比较内容指纹，不保留原文）。 */
  readonly output: string;
  /**
   * 调用参数（R33，可选）：给了才参与 `failure-streak` 检测（同调用连续失败断路）。
   * 缺省时失败观测只计入次数不关联身份。
   */
  readonly arguments?: Record<string, unknown> | undefined;
}
