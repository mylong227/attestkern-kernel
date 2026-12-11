
/** 探测输入（全部可注入，便于在 Windows/macOS 上确定性单测）。 */
export interface LandlockProbeInput {
  /** 平台名（默认 `process.platform`）。 */
  readonly platform?: string | undefined;
  /** 内核版本（默认 `os.release()`）。 */
  readonly kernelRelease?: string | undefined;
  /** 内核可见性判定路径（默认 {@link LinuxLandlockSandbox.SECURITY_FS_PATH}）。 */
  readonly securityFsPath?: string | undefined;
  /** 该路径是否可读（默认真访问文件系统）。 */
  readonly securityFsReadable?: boolean | undefined;
  /** helper 路径（默认读 `ATTESTKERN_LANDLOCK_HELPER`）。 */
  readonly helperPath?: string | null | undefined;
  /** helper 是否可执行（默认真做 `X_OK` 访问检查）。 */
  readonly helperExecutable?: boolean | undefined;
}
