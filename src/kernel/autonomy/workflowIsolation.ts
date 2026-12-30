import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BoundedFileObserver } from '../util/api/fileAccess.ts';
import type { WorkflowIntegration } from './workflowIsolation/workflowIntegration.ts';
import type { WorkflowIsolatedRunOptions } from './workflowIsolatedRun/workflowIsolatedRunOptions.ts';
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
  private static readonly MAX_BYTES = 64 * 1024 * 1024;
  private base = '';
  private candidate?: { paths: readonly string[]; patch: Buffer };
  private preserveWorktree = false;

  /**
   * @param root 隔离工作区根（worktree 路径）。
   * @param repoRoot 主工作区根。
   */
  public constructor(
    /** 隔离工作区根（worktree 路径）。 */
    public readonly root: string,
    private readonly repoRoot: string,
    private readonly files: BoundedFileObserver,
  ) {}

  /**
   * 校验主仓并创建 detached worktree（失败时抛出带原因的错误）。
   * @throws AttestError 非 git 仓库 / worktree 创建失败。
   */
  public initializeGit(): void {
    try {
      if (this.git(this.repoRoot, ['rev-parse', '--show-prefix']).toString('utf8').trim()) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '隔离工作区必须是仓库根目录');
      }
      execFileSync('git', ['-C', this.repoRoot, 'worktree', 'add', '--detach', this.root, 'HEAD'], {
        stdio: 'ignore',
        timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
      });
      this.base = this.git(this.root, ['rev-parse', 'HEAD']).toString('utf8').trim();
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
    const patch = this.git(this.root, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-renames', this.base]);
    const paths = this.names(this.root, ['diff', '--cached', '--name-only', '--no-renames', '-z', this.base]);
    this.candidate = { paths, patch };
    return [...paths];
  }

  /** 门禁后只应用已审查的补丁，不再重新暂存。父树不同则必须由宿主重新检查。 */
  public async commit(verify?: WorkflowIsolatedRunOptions['verifyIntegration']): Promise<WorkflowIntegration> {
    if (!this.candidate) throw new AttestError(ErrorCode.NOT_READY, '未准备隔离工作树补丁');
    const { paths, patch } = this.candidate;
    if (!patch.length) return { ok: true, state: 'unchanged' };
    let baseline: string | undefined;
    let revision: string | undefined;
    let state: WorkflowIntegration['state'] = 'requires-verification';
    let applied = false;
    try {
      const candidate = await this.revision(this.root);
      const parent = await this.revision(this.repoRoot);
      baseline = parent.digest;
      if (!parent.dirty || verify) {
        execFileSync('git', ['-C', this.repoRoot, 'apply', '--binary', '-'], {
          input: patch, stdio: ['pipe', 'ignore', 'pipe'], timeout: WorkflowIsolation.GIT_TIMEOUT_MS,
        });
        applied = true;
        state = 'verification-failed';
        revision = (await this.revision(this.repoRoot)).digest;
        const confirmed = verify ? await verify(this.repoRoot, paths) === true : candidate.digest === revision;
        if (confirmed && revision === (await this.revision(this.repoRoot)).digest) {
          return { ok: true, state: verify ? 'verified' : 'identical', baseline, revision };
        }
      }
    } catch {
      // 保留失败阶段，避免把 git 的错误正文、命令和环境带到工具结果。
      state = applied ? 'verification-failed' : 'apply-failed';
    }
    return this.retain(patch, { ok: false, state, ...(baseline ? { baseline } : {}), ...(revision ? { revision } : {}) });
  }

  /** 版本绑定同一基线和所有差异文件的字节。包含暂存区与未跟踪文件。 */
  private async revision(root: string): Promise<{ digest: string; dirty: boolean }> {
    const names = (): string[] => [...new Set([
      ...this.names(root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z', this.base]),
      ...this.names(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])].sort();
    const paths = names();
    const hash = createHash('sha256').update(this.base);
    let remaining = WorkflowIsolation.MAX_BYTES;
    const canonical = realpathSync(root);
    for (const path of paths) {
      const file = resolve(canonical, path);
      const info = lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!info) {
        hash.update(JSON.stringify([path, null]));
        continue;
      }
      if (!info.isFile() || info.size > remaining || realpathSync(file) !== file) {
        throw new AttestError(ErrorCode.CONFLICT, '工作树存在无法确认的文件');
      }
      const digest = await this.files.digest(file, info);
      if (!digest) throw new AttestError(ErrorCode.CONFLICT, '文件在检查期间发生变化');
      remaining -= Number(info.size);
      hash.update(JSON.stringify([path, String(info.mode), digest]));
    }
    if (this.git(root, ['rev-parse', 'HEAD']).toString('utf8').trim() !== this.base ||
        JSON.stringify(names()) !== JSON.stringify(paths)) {
      throw new AttestError(ErrorCode.CONFLICT, '工作树基线发生变化');
    }
    return { digest: hash.digest('hex'), dirty: paths.length > 0 };
  }

  private names(root: string, args: readonly string[]): string[] {
    const names = new TextDecoder('utf-8', { fatal: true }).decode(this.git(root, args)).split('\0').filter(Boolean);
    if (names.length > 4096) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '隔离工作树变更过多');
    return names;
  }

  private git(root: string, args: readonly string[]): Buffer {
    return execFileSync('git', ['-C', root, ...args], {
      maxBuffer: WorkflowIsolation.MAX_BYTES, timeout: WorkflowIsolation.GIT_TIMEOUT_MS, stdio: 'pipe',
    });
  }

  private retain(patch: Buffer, failure: WorkflowIntegration): WorkflowIntegration {
    try {
      const directory = mkdtempSync(join(dirname(this.root), 'attestkern-wf-patch-'));
      const patchPath = join(directory, 'changes.patch');
      writeFileSync(patchPath, patch, { mode: 0o600, flag: 'wx' });
      writeFileSync(join(directory, 'integration.json'), JSON.stringify({ ...failure, base: this.base }),
        { mode: 0o600, flag: 'wx' });
      return { ...failure, patchPath };
    } catch {
      this.preserveWorktree = true;
      throw new AttestError(ErrorCode.CONFLICT, `无法保存补丁，已保留隔离工作树 ${this.root}`);
    }
  }

  /**
   * 丢弃隔离工作区（删除 worktree 与临时目录）。
   * @returns 无返回值。
   */
  public discard(): void {
    if (this.preserveWorktree) return;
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
