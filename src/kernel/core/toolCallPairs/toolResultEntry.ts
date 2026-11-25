
/** 一条工具结果事件的结构化视图（逐条保留，不与调用是否配对挂钩）。 */
export interface ToolResultEntry {
  /** 配对键；`payload.callId` 非字符串或缺失时为 `undefined`（无法配对）。 */
  readonly callId: string | undefined;
  /** 严格成功口径：`payload.ok === true`（其余一律不算成功）。 */
  readonly ok: boolean;
  /** 严格失败口径：`payload.ok === false`（`undefined` / 非布尔值两者皆 false）。 */
  readonly failed: boolean;
  /** 输出文本（非字符串或缺失归 `''`）。 */
  readonly output: string;
  /** 事件下标。 */
  readonly index: number;
}
