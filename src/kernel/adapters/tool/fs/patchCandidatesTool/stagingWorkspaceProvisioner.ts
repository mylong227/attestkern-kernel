import { constants, existsSync, symlinkSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ErrorMessage } from '../../../../../foundation/errorMessage.ts';
import { log } from '../../../../util/api/logging.ts';

/**
 * 暂存工作区的物化服务：创建临时目录、复制真实工作区并挂接依赖目录。
 *
 * 失败时清理已分配的临时目录并原样抛出原始错误；目录布局策略集中在这里，
 * 隔离句柄 `StagingWorkspace` 只负责后续写入与释放。
 */
export class StagingWorkspaceProvisioner {
  /** 不进入拷贝的运行时/版本控制目录（按路径段匹配，不按子串）。 */
  private static readonly EXCLUDED_DIRS: ReadonlySet<string> = new Set([
    '.git',
    'node_modules',
    'dist',
    '.attestkern-worktrees',
    '.attestkern-storage',
    '.tmp',
    'coverage',
  ]);

  public constructor(private readonly links = { existsSync, symlinkSync }) {}

  /**
   * 复制真实工作区到临时目录。
   *
   * @param root 真实工作区根。
   * @returns 已复制并挂接依赖的临时工作区路径。
   */
  public async provision(root: string): Promise<string> {
    const path = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
    try {
      // 异步拷贝：同步 `cpSync` 会在事件循环上整树复制（工作区可达数百 MB），
      // 阻塞同进程的并行工具调用、审批与取消信号。
      await cp(root, path, {
        recursive: true,
        // 支持 CoW 的文件系统（btrfs/APFS/ReFS）走 reflink，拷贝成本接近 O(1)；
        // 不支持时 FICLONE 自动回落为普通复制（不会失败）。
        mode: constants.COPYFILE_FICLONE,
        filter: (source: string) => !StagingWorkspaceProvisioner.EXCLUDED_DIRS.has(basename(source)),
      });
      await this.copyIfPresent(root, path, 'dist');
      this.linkIfPresent(root, path, 'node_modules');
      return path;
    } catch (error) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  /**
   * 把真实工作区里的构建产物复制到隔离树（**不链接**：构建写入必须留在隔离树内）。
   *
   * @param root 真实工作区根。
   * @param staging 隔离工作区根。
   * @param name 目录名（`dist`）。
   * @returns 无返回值。
   */
  private async copyIfPresent(root: string, staging: string, name: string): Promise<void> {
    const source = join(root, name);
    if (!existsSync(source)) return;
    await cp(source, join(staging, name), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    });
  }

  /**
   * 把真实工作区里的依赖目录以链接方式挂到隔离树。
   *
   * @param root 真实工作区根。
   * @param staging 隔离工作区根。
   * @param name 目录名（`node_modules`）。
   * @returns 无返回值。
   */
  private linkIfPresent(root: string, staging: string, name: string): void {
    const source = join(root, name);
    if (!this.links.existsSync(source)) return;
    const destination = join(staging, name);
    if (this.links.existsSync(destination)) return;
    try {
      this.links.symlinkSync(source, destination, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      // 链接失败不阻断：没有依赖目录时测试会自己报「找不到模块」，比拒绝整个候选更可诊断。
      log.warn('tool.patch_candidates.staging.link_failed', {
        source,
        destination,
        error: String(ErrorMessage.of(error)),
      });
    }
  }
}
