import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 工作流 worktree 级隔离（2026-10-29，A5）。
 *
 * 在独立 git worktree 里跑步骤，成功才把改动以二进制 patch 形式应用回主工作区；
 * 失败则丢弃。只支持 git 仓库（非 git 工作区 fail-closed，不静默退化）。
 */
export class WorkflowIsolation {
  /** git 调用的时间上界：卡在 index.lock/凭证提示时不得无限阻塞事件循环。 */
  public static readonly GIT_TIMEOUT_MS = 30_000;

  /**
   * @param root 隔离工作区根（worktree 路径）。
   * @param repoRoot 主工作区根。
   */
  public constructor(
    /** 隔离工作区根（worktree 路径）。 */
    public readonly root: string,
    private readonly repoRoot: string,
  ) {}

  /**
   * 校验主仓并创建 detached worktree（失败时抛出带原因的错误）。
   * @throws AttestError 非 git 仓库 / worktree 创建失败。
   */
  public initializeGit(): void {
    try {
      execFileSync('git', ['-C', this.repoRoot, 'rev-parse', '--is-inside-work-tree'], {
        stdio: 'ignore',
        timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
      });
      execFileSync('git', ['-C', this.repoRoot, 'worktree', 'add', '--detach', this.root, 'HEAD'], {
        stdio: 'ignore',
        timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
      });
    } catch (error) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT,
        `workflow 隔离需要可用的 git 仓库（${String(this.repoRoot)}）：${String(ErrorMessage.of(error))}`,
      );
    }
  }

  /**
   * 暂存隔离工作区的全部改动并返回变更路径（供提交前门禁逐路径裁决）。
   * @returns 变更路径（相对隔离工作区根；无改动为空数组）。
   */
  public changedPaths(): readonly string[] {
    execFileSync('git', ['-C', this.root, 'add', '-A'], {
      stdio: 'ignore',
      timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
    });
    const output = execFileSync(
      'git',
      ['-C', this.root, 'diff', '--cached', '--name-only', 'HEAD'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: WorkflowIsolation.GIT_TIMEOUT_MS },
    );
    return output
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  }

  /**
   * 把隔离工作区的全部改动应用回主工作区。
   * @returns 应用的字节数（0 表示无改动）。
   * @throws Error patch 冲突/应用失败。
   */
  public commit(): number {
    execFileSync('git', ['-C', this.root, 'add', '-A'], {
      stdio: 'ignore',
      timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
    });
    const patch = execFileSync('git', ['-C', this.root, 'diff', '--cached', '--binary', 'HEAD'], {
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
      timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
    });
    if (patch.length === 0) return 0;
    execFileSync('git', ['-C', this.repoRoot, 'apply', '--binary', '-'], {
      input: patch,
      stdio: ['pipe', 'ignore', 'pipe'],
      timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
    });
    return patch.length;
  }

  /**
   * 丢弃隔离工作区（删除 worktree 与临时目录）。
   * @returns 无返回值。
   */
  public discard(): void {
    try {
      execFileSync('git', ['-C', this.repoRoot, 'worktree', 'remove', '--force', this.root], {
        stdio: 'ignore',
        timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
      });
    } catch {
      // worktree 已被手工删除时，remove 会失败；下面再兜底清目录。
    }
    if (existsSync(this.root)) rmSync(this.root, { recursive: true, force: true });
  }
}
