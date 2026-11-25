import type { DiagnosticsTimerHandle } from "./diagnosticsTimerHandle.ts";

/** 等待推送诊断的登记项。 */
export interface DiagnosticsWaiter {
  /** 关注的文件绝对路径。 */
  readonly file: string;
  /** 收到推送时回调 true。 */
  readonly resolve: (received: boolean) => void;
  /** 超时定时器（**刻意不 `unref()`**）。 */
  readonly timer: DiagnosticsTimerHandle;
}
