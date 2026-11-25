import type { LandlockProbeReport } from "../linuxLandlockSandbox.ts";

/** 能力表输入（全部可注入，便于跨平台确定性单测）。 */
export interface SandboxCapabilityInput {
  /** 平台名（默认 `process.platform`）。 */
  readonly platform?: string | undefined;
  /** 命令存在性判定（默认按 PATH 做纯文件系统扫描，不 spawn `which`）。 */
  readonly commandExists?: ((command: string) => boolean) | undefined;
  /** 进程是否已提权（仅 Windows 有意义；默认 false，避免把未提权误报成可用）。 */
  readonly elevated?: boolean | undefined;
  /** Landlock 探测报告（默认按真实内核/环境探测）。 */
  readonly landlock?: LandlockProbeReport | undefined;
}
