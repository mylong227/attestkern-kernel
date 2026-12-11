import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LongTaskSandboxOptions } from "./longTaskSandboxOptions.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 隔离沙箱：把 fixture 复制进临时目录并初始化 git（每任务每次运行一个独立仓库）。
 */
export class LongTaskSandbox {
  /** 隔离仓库绝对路径。 */
  public readonly dir: string;
  /** 是否成功初始化 git 仓库（失败即抛错，不会静默降级为非隔离运行）。 */
  public readonly git: boolean;

  /**
   * @param dir 隔离仓库绝对路径。
   * @param git 是否已初始化 git。
   */
  private constructor(dir: string, git: boolean) {
    this.dir = dir;
    this.git = git;
  }

  /**
   * 物化一个隔离仓库。
   * @param options 任务、fixture 根与临时父目录。
   * @returns 沙箱句柄。
   */
  public static materialize(options: LongTaskSandboxOptions): LongTaskSandbox {
    const fixture = join(options.fixturesRoot, options.spec.repo);
    if (!existsSync(fixture) || !statSync(fixture).isDirectory()) {
      throw new AttestError(ErrorCode.NOT_FOUND, `fixture 不存在：${String(fixture)}`);
    }
    mkdirSync(options.rootDir, { recursive: true });
    const dir = mkdtempSync(join(options.rootDir, `${options.spec.id}-`));
    cpSync(fixture, dir, { recursive: true });
    if (options.initGit === false) {
      return new LongTaskSandbox(dir, false);
    }
    LongTaskSandbox.initGit(dir, options.spec.id);
    return new LongTaskSandbox(dir, true);
  }

  /**
   * 在隔离仓库里初始化 git 并提交 fixture 快照（失败即抛错）。
   * @param dir 仓库目录。
   * @param id 任务 id（提交信息用）。
   * @returns 无返回值。
   */
  private static initGit(dir: string, id: string): void {
    const run = (args: readonly string[]): void => {
      const result = spawnSync('git', [...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.status !== 0) {
        const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
        throw new AttestError(ErrorCode.INTERNAL_ERROR, `git ${String(args.join(' '))} 失败（隔离仓库没建起来）：${String(detail)}`);
      }
    };
    run(['init', '-q']);
    run(['add', '-A']);
    run([
      '-c',
      'user.email=eval@attestkern.local',
      '-c',
      'user.name=attestkern-eval',
      'commit',
      '-q',
      '-m',
      `fixture: ${id}`,
    ]);
  }
}
