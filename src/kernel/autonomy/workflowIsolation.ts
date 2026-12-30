import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { IntegrationTree } from './workflowIsolation/integrationTree.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/api/workspace.ts';
import { dirname, join } from 'node:path';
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
  public static readonly GIT_TIMEOUT_MS = IntegrationTree.GIT_TIMEOUT_MS;
  private readonly tree: IntegrationTree;
  private initial?: Awaited<ReturnType<IntegrationTree['revision']>>;
  private consumed = false;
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
    files: BoundedFileObserver,
  ) {
    this.tree = new IntegrationTree(files);
  }

  /** 在运行步骤和审批之前冻结父目录，补丁只能在该基线上提交。 */
  public async capture(): Promise<void> {
    this.initial = await this.tree.revision(this.repoRoot, this.base);
  }

  public stage(patch: Buffer): readonly string[] {
    this.tree.git(this.root, ['apply', '--index', '--binary', '-'], patch);
    return this.changedPaths();
  }

  public get allocation() {
    return this.initial;
  }

  public get patch(): Buffer {
    if (!this.candidate) throw new AttestError(ErrorCode.NOT_READY, '未准备隔离工作树补丁');
    return Buffer.from(this.candidate.patch);
  }

  /**
   * 校验主仓并创建 detached worktree（失败时抛出带原因的错误）。
   * @throws AttestError 非 git 仓库 / worktree 创建失败。
   */
  public initializeGit(): void {
    try {
      this.base = this.tree.head(this.repoRoot);
      this.tree.git(this.repoRoot, ['worktree', 'add', '--detach', this.root, this.base]);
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
    this.tree.git(this.root, ['add', '-A']);
    const patch = this.tree.git(this.root, ['diff', '--cached', '--binary', '--no-ext-diff', '--no-renames', this.base]);
    const paths = this.tree.names(this.root, ['diff', '--cached', '--name-only', '--no-renames', '-z', this.base]);
    this.candidate = { paths: Object.freeze(paths), patch };
    return [...paths];
  }

  /** 门禁后只应用已审查的补丁，不再重新暂存。父树不同则必须由宿主重新检查。 */
  public async commit(
    verify?: WorkflowIsolatedRunOptions['verifyIntegration'],
    strict?: {
      readonly authorize: () => Promise<void>;
      readonly verify: () => Promise<boolean>;
      readonly confirm: () => Promise<void>;
      readonly guard: () => void;
      readonly signal: AbortSignal;
    },
  ): Promise<WorkflowIntegration> {
    if (!this.candidate) throw new AttestError(ErrorCode.NOT_READY, '未准备隔离工作树补丁');
    const { paths, patch } = this.candidate;
    if (!patch.length) return { ok: true, state: 'unchanged' };
    if (this.consumed) throw new AttestError(ErrorCode.CONFLICT, '此补丁已经应用');
    const patchId = createHash('sha256').update(patch).digest('hex');
    let baseline = this.initial?.digest;
    let revision: string | undefined;
    let applied = false;
    let reason = 'apply-failed';
    let conflicts: readonly string[] = [];
    let state: WorkflowIntegration['state'] = 'apply-failed';
    try {
      const candidate = await this.tree.revision(this.root, this.base, strict?.signal);
      const confirmed = await WorkspaceFileCoordinator.of(this.repoRoot).withWrite(
        join(this.repoRoot, '.attestkern-integration'), async lease => {
          const parent = await this.tree.revision(this.repoRoot, this.base, strict?.signal);
          baseline ??= parent.digest;
          conflicts = parent.paths.filter(path => paths.includes(path));
          if (conflicts.length || baseline !== parent.digest || this.consumed) {
            reason = conflicts.length ? 'path-conflict' : 'parent-changed';
            return false;
          }
          if (!strict && !verify && parent.dirty) {
            state = 'requires-verification';
            reason = 'dirty-parent';
            return false;
          }
          this.tree.git(this.repoRoot, ['apply', '--check', '--binary', '-'], patch);
          if (strict) {
            reason = 'authorization-failed';
            await strict.authorize();
          }
          reason = 'parent-changed';
          const before = await this.tree.revision(this.repoRoot, this.base, strict?.signal);
          if (before.digest !== baseline) return false;
          lease.guard();
          strict?.guard();
          reason = 'apply-failed';
          this.tree.git(this.repoRoot, ['apply', '--binary', '-'], patch);
          this.consumed = applied = true;
          state = 'verification-failed';
          reason = 'verification-failed';
          revision = (await this.tree.revision(this.repoRoot, this.base)).digest;
          const ok = strict ? await strict.verify() : verify ? await verify(this.repoRoot, paths) : candidate.digest === revision;
          lease.guard();
          strict?.guard();
          if (revision !== (await this.tree.revision(this.repoRoot, this.base)).digest) {
            reason = 'revision-changed';
            return false;
          }
          if (ok === true && strict) {
            reason = 'not-saved';
            await strict.confirm();
            reason = 'revision-changed';
            if (revision !== (await this.tree.revision(this.repoRoot, this.base)).digest) return false;
            lease.guard();
            strict.guard();
          }
          return ok === true;
        }, { signal: strict?.signal },
      );
      if (confirmed) {
        return { ok: true, state: strict || verify ? 'verified' : 'identical', baseline, revision,
          applied, paths, patchId, deliverable: strict !== undefined };
      }
    } catch {
      if (strict?.signal.aborted) reason = 'cancelled';
    }
    const failure = { ok: false, applied, state, reason, conflicts, paths, patchId, deliverable: false,
      ...(baseline && { baseline }), ...(revision && { revision }) };
    // 宿主已逐份持久化原始补丁。重复写临时件失败不得掩盖真实的应用状态。
    return strict ? failure : this.retain(patch, failure);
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
      this.tree.git(this.repoRoot, ['worktree', 'remove', '--force', this.root]);
    } catch {
      // worktree 已被手工删除时，remove 会失败；下面再兜底清目录。
    }
    if (existsSync(this.root)) rmSync(this.root, { recursive: true, force: true });
  }
}
