import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LongTaskSandboxOptions } from "./longTaskSandboxOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 隔离沙箱：保存 fixture 复制后的独立目录与 git 状态；物化由实例方法承担。
 */
export class LongTaskSandbox {
  /** 独立目录和 Git 初始化状态。要求 Git 时，失败直接抛错。 */
  public readonly dir: string;
  public readonly git: boolean;

  /** @param dir 独立目录。 @param git 是否已初始化 git。 */
  public constructor(dir = '', git = false) {
    this.dir = dir;
    this.git = git;
  }

  /** 物化一个隔离仓库（薄兼容入口，委托给实例 {@link LongTaskSandbox.build}）。 */
  public static materialize(options: LongTaskSandboxOptions): LongTaskSandbox {
    return new LongTaskSandbox().build(options);
  }

  public build(options: LongTaskSandboxOptions): LongTaskSandbox {
    const fixture = join(options.fixturesRoot, options.spec.repo);
    if (!existsSync(fixture) || !statSync(fixture).isDirectory()) {
      throw new AttestError(ErrorCode.NOT_FOUND, `fixture 不存在：${String(fixture)}`);
    }
    mkdirSync(options.rootDir, { recursive: true });
    const dir = mkdtempSync(join(options.rootDir, `${options.spec.id}-`));
    cpSync(fixture, dir, { recursive: true });
    const git = options.initGit !== false;
    if (git) this.initGit(dir, options.spec.id);
    return new LongTaskSandbox(dir, git);
  }

  private initGit(dir: string, id: string): void {
    const run = (args: readonly string[]): void => {
      const result = spawnSync('git', [...args], {
        cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.status !== 0) {
        const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `git ${String(args.join(' '))} 失败（隔离仓库没建起来）：${String(detail)}`);
      }
    };
    run(['init', '-q']);
    run(['add', '-A']);
    const identity = ['-c', 'user.email=eval@attestkern.local', '-c', 'user.name=attestkern-eval'];
    run([...identity, 'commit', '-q', '-m', `fixture: ${id}`]);
  }
}
