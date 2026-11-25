
/** 启动选项。 */
export interface ChromeProcessOptions {
  /** 可执行文件绝对路径。 */
  readonly executable: string;
  /** 用户数据目录（必须是本进程独占的临时目录，避免污染用户配置或互相串味）。 */
  readonly userDataDir: string;
  /** 额外命令行参数（会拼在内置参数之后）。 */
  readonly extraArgs?: readonly string[] | undefined;
  /** 等待 DevTools 端点就绪的超时毫秒数（默认 30s）。 */
  readonly launchTimeoutMs?: number | undefined;
}
