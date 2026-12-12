/** `vm` 档 Worker 入参：源码、文件名与同步段超时。 */
export interface IsolationVmWorkerData {
  /** 载荷源码（由调用方包成表达式后求值）。 */
  readonly code: string;
  /** 错误定位文件名。 */
  readonly filename: string;
  /** `runInContext` 的同步段超时（毫秒）。 */
  readonly timeoutMs: number;
}