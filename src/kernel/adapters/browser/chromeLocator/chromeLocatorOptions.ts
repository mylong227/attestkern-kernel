
/** 定位选项（全部可注入，便于测试脱离本机环境）。 */
export interface ChromeLocatorOptions {
  /** 显式指定的可执行文件（最高优先级）。 */
  readonly explicit?: string | undefined;
  /** 环境变量表（默认 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** 平台名（默认 `process.platform`）。 */
  readonly platform?: string | undefined;
  /** 存在性判定（默认 `fs.existsSync`，测试可注入）。 */
  readonly exists?: ((path: string) => boolean) | undefined;
  /** `PATH` 上的命令名（POSIX 用，默认见 {@link ChromeLocator.PATH_COMMANDS}）。 */
  readonly pathCommands?: readonly string[] | undefined;
}
