import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';

/** 只检查 PATH 上的命令文件，不启动子进程。 */
export class SandboxCommandProbe {
  private readonly exists: (path: string) => boolean;
  private readonly environment: () => NodeJS.ProcessEnv;

  public constructor(exists: SandboxCommandProbe['exists'], environment: SandboxCommandProbe['environment']) {
    this.exists = exists;
    this.environment = environment;
  }

  public commandOnPath(
    command: string,
    platform: string,
    env: Readonly<Record<string, string | undefined>> = this.environment(),
  ): boolean {
    const dirs = (env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '');
    const suffixes = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
    return dirs.some((dir) =>
      suffixes.some((suffix) => this.exists(join(dir, `${command}${suffix}`))),
    );
  }
}

export const sandboxCommandProbe = new SandboxCommandProbe(existsSync, () => adapterEnvironment.current());
