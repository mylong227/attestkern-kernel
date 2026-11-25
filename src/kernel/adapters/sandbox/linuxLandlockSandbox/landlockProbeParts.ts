
/** 推导原因所需的探测切片（仅供 {@link LinuxLandlockSandbox} 内部使用）。 */
export interface LandlockProbeParts {
  readonly platform: string;
  readonly available: boolean;
  readonly kernelRelease: string;
  readonly landlockAbi: number | null;
  readonly securityFsReadable: boolean;
  readonly helperPath: string | null;
  readonly helperExecutable: boolean;
}
