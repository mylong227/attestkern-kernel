import { readFileSync } from 'node:fs';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';

/** 启动时固定子进程可继承的键，每次投影只取调用方给出的环境。 */
export class ChildProcessEnvironment {
  private readonly allowed: ReadonlySet<string>;

  public constructor(keys: unknown) {
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === 'string' && key !== '')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '子进程环境白名单必须是非空键名组成的数组');
    }
    this.allowed = new Set(keys);
  }

  public project(environment: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(environment).filter(([name]) => this.allowed.has(name.toUpperCase())));
  }
}

export const childProcessEnvironment = new ChildProcessEnvironment(
  JSON.parse(readFileSync(new URL('../../../defaults/child-process-environment.json', import.meta.url), 'utf8')),
);
