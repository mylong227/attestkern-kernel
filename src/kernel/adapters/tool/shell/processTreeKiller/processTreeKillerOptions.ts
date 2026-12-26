/** 进程树终止器实际用到的平台操作。测试可独立替换信号与 taskkill，不触碰真实进程。 */
export interface ProcessTreeKillerOptions {
  readonly platform?: NodeJS.Platform;
  readonly kill?: (pid: number, signal: 'SIGKILL') => void;
  readonly exec?: (
    command: string,
    args: string[],
    options: { stdio: 'ignore'; timeout: number },
  ) => void;
  readonly spawn?: (
    command: string,
    args: string[],
    options: { stdio: 'ignore'; windowsHide: true },
  ) => {
    on(event: 'error', listener: () => void): void;
    on(event: 'exit', listener: (code: number | null) => void): void;
  };
}
