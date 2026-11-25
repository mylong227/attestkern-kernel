
/** 终止装配的句柄：`clear()` 撤销定时器与取消订阅，`terminate()` 终止整棵树。 */
export interface TerminationHandle {
  clear(): void;
  terminate(): void;
  /** 绑定「终止后宽限期到期仍未收到 close」的兜底收尾回调（见 `run` 内注释）。 */
  onGiveUp(callback: () => void): void;
}
