
/** Landlock 探测结论（能力自述的原始依据）。 */
export interface LandlockProbeReport {
  /** 本后端是否真的可用（= Linux + helper 可执行）。 */
  readonly available: boolean;
  /** 判定所用平台名。 */
  readonly platform: string;
  /** 内核版本（`os.release()` 或其注入值）。 */
  readonly kernelRelease: string;
  /** 由内核版本推导出的 Landlock ABI 等级；不支持时为 null。 */
  readonly landlockAbi: number | null;
  /** 内核可见性判定路径（`/sys/kernel/security/landlock`）。 */
  readonly securityFsPath: string;
  /** 该路径是否可读（= Landlock LSM 已启用）。 */
  readonly securityFsReadable: boolean;
  /** `ATTESTKERN_LANDLOCK_HELPER` 解析结果；未配置为 null。 */
  readonly helperPath: string | null;
  /** helper 是否可执行。 */
  readonly helperExecutable: boolean;
  /** 人话原因（不可用时即 fail-closed 的可执行原因）。 */
  readonly reason: string;
}
