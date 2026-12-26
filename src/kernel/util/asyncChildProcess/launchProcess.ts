import type { ChildProcess, SpawnOptions } from 'node:child_process';

/** 进程启动边界只需要管道、终态事件和终止能力。 */
export type LaunchProcess = (
  file: string,
  args: readonly string[],
  options: SpawnOptions,
) => Pick<ChildProcess, 'pid' | 'stdout' | 'stderr' | 'stdin' | 'kill'> & {
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
};
