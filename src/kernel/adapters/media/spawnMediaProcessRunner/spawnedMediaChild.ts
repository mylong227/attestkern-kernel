
/**
 * 已启动子进程里本执行器真正用到的最小面（`ChildProcess` 的窄化）。
 *
 * 存在的理由：本类的**判定**（超时真杀、输出截断、ENOENT 不炸宿主、收尾清理）全都
 * 发生在事件回调里，只有能注入替身进程才可判——而 `ChildProcess` 是个巨型接口，
 * 单测无法构造。窄化后替身只需实现这 4 个成员。
 */
export interface SpawnedMediaChild {
  /** stdout 数据流（本类只订阅 `data`）。 */
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer) => void): unknown };
  /** stderr 数据流（本类只订阅 `data`）。 */
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown };
  /**
   * 订阅进程事件。
   *
   * @param event 事件名（`error` / `close`）。
   * @param listener 事件回调。
   * @returns 无返回值（实现多返回 `this`，本类不依赖）。
   */
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  /**
   * 终止进程（超时与取消两条路径都用它）。
   *
   * @param signal 可选信号名（缺省 SIGTERM；SIGKILL 兜底路径用）。真实 ChildProcess 原生支持。
   * @returns 无返回值（实现多返回是否成功，本类不依赖）。
   */
  kill(signal?: NodeJS.Signals): void;
}
