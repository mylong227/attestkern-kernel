
/** 定时器句柄（不透明；缺省实现即 Node `setTimeout` 的返回值）。 */
export type DiagnosticsTimerHandle = ReturnType<typeof setTimeout>;
