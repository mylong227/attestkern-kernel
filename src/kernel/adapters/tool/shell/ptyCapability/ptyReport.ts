import type { PtyMode } from "./ptyMode.ts";

/** 探测结论。 */
export interface PtyReport {
  /** 命中的能力等级。 */
  readonly mode: PtyMode;
  /** 是否可用（`unavailable` 时为 false）。 */
  readonly available: boolean;
  /** 判定所用平台名。 */
  readonly platform: string;
  /** 父进程是否持有真终端。 */
  readonly hasTty: boolean;
  /** 是否探测到 GNU `script`。 */
  readonly scriptAvailable: boolean;
  /** 人话原因；不可用时即 fail-closed 的**可执行**原因。 */
  readonly reason: string;
}
