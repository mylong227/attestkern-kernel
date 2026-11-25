
/** 探测输入（全部可注入，便于跨平台确定性单测）。 */
export interface PtyProbe {
  /** 平台名（默认 `process.platform`）。 */
  readonly platform?: string | undefined;
  /** 父进程是否持有可继承的真终端（默认按 stdin + stdout 的 isTTY 判定）。 */
  readonly hasTty?: boolean | undefined;
  /** GNU `script` 是否可用（默认按 {@link PtyCapability.scriptAvailable} 探测）。 */
  readonly scriptAvailable?: boolean | undefined;
  /** 查找 `script` 的候选目录（缺省 PATH + {@link PtyCapability.FALLBACK_DIRS}）。 */
  readonly searchDirs?: readonly string[] | undefined;
}
