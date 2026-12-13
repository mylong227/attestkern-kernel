import { constants, existsSync, symlinkSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { ErrorMessage } from '../../../../util/errorMessage.ts';
import { log } from '../../../../util/logger.ts';
import { WorkspaceGuard } from '../../../../util/workspaceGuard.ts';

/**
 * `patch_candidates` 的**隔离试验工作区**（copy-on-write 的简化实现）。
 *
 * 为什么需要它（2026-12-12 CR R3-U4 剩余项）：旧实现把每个候选**写进真实工作区**再跑测试，
 * 靠 finally 恢复 + 崩溃日志兜底；测试窗口内别的进程仍能看到候选内容，崩溃也只能等下次
 * 调用恢复。本类把候选写入一份临时拷贝，真实工作区在试验期间**一个字节都不改**。
 *
 * ## 边界
 *
 * - 拷贝排除 `.git` / `node_modules` / `dist` 等运行时目录；`node_modules` 以目录链接
 *   （Windows junction / POSIX symlink）挂回，避免每个候选复制数百 MB 依赖；`dist` 则**复制**
 *   而不是链接——测试命令常包含 `npm run build`，链接会让构建产物写回真实工作区，破坏
 *   「试验期间一个字节都不改」的承诺；
 * - `node_modules` 仍是链接：安装依赖或工具缓存的测试会穿透到真实目录。这是体积与隔离的
 *   显式取舍，依赖安装类测试应关闭 staging 或改用独立工作区；
 * - 不复制 `.git`：依赖 git 元数据的测试应在调用方显式关闭 staging（或改用真实试跑模式）；
 * - 拷贝的是**调用时快照**：候选计算后目标被外部改动的，仍由 `staleTarget` 在创建拷贝前拒绝。
 */
export class StagingWorkspace {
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

  /** 隔离工作区根（临时目录）。 */
  public readonly path: string;
  /** 路径遏制（候选目标必须落在隔离根内）。 */
  private readonly guard: WorkspaceGuard;

  /**
   * @param path 已创建并复制完成的临时工作区根。
   */
  private constructor(path: string) {
    this.path = path;
    this.guard = new WorkspaceGuard(path);
  }

  /**
   * 复制真实工作区到临时目录。
   *
   * @param root 真实工作区根。
   * @returns 隔离工作区（含 cleanup）。
   */
  public static async create(root: string): Promise<StagingWorkspace> {
    const path = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
    try {
      // 异步拷贝：同步 `cpSync` 会在事件循环上整树复制（工作区可达数百 MB），
      // 阻塞同进程的并行工具调用、审批与取消信号。
      await cp(root, path, {
        recursive: true,
        // 支持 CoW 的文件系统（btrfs/APFS/ReFS）走 reflink，拷贝成本接近 O(1)；
        // 不支持时 FICLONE 自动回落为普通复制（不会失败）。
        mode: constants.COPYFILE_FICLONE,
        filter: (source: string) => !StagingWorkspace.EXCLUDED_DIRS.has(basename(source)),
      });
      await StagingWorkspace.copyIfPresent(root, path, 'dist');
      StagingWorkspace.linkIfPresent(root, path, 'node_modules');
      return new StagingWorkspace(path);
    /* v8 ignore start */
    } catch (error) {
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    /* v8 ignore stop */
  }

  /**
   * 把候选输出写进隔离工作区（目标路径必须落在隔离根内）。
   *
   * @param outputs 相对路径 → 候选内容。
   * @returns 无返回值。
   */
  public async apply(outputs: ReadonlyMap<string, string>): Promise<void> {
    for (const [target, content] of outputs) {
      const absolute = this.guard.resolveSafe(target);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, content, 'utf8');
    }
  }

  /**
   * 删除隔离工作区；失败只告警（隔离目录在系统临时区，不反噬业务结果）。
   *
   * @returns 无返回值。
   */
  public async cleanup(): Promise<void> {
    try {
      await rm(this.path, { recursive: true, force: true });
    /* v8 ignore start */
    } catch (error) {
      log.warn('tool.patch_candidates.staging.cleanup_failed', {
        path: this.path,
        error: String(ErrorMessage.of(error)),
      });
    }
    /* v8 ignore stop */
  }

  /**
   * 把真实工作区里的构建产物复制到隔离树（**不链接**：构建写入必须留在隔离树内）。
   *
   * @param root 真实工作区根。
   * @param staging 隔离工作区根。
   * @param name 目录名（`dist`）。
   * @returns 无返回值。
   */
  private static async copyIfPresent(root: string, staging: string, name: string): Promise<void> {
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
  private static linkIfPresent(root: string, staging: string, name: string): void {
    const source = join(root, name);
    if (!existsSync(source)) return;
    const destination = join(staging, name);
    /* v8 ignore next 1 */
    if (existsSync(destination)) return;
    try {
      symlinkSync(source, destination, process.platform === 'win32' ? 'junction' : 'dir');
    /* v8 ignore start */
    } catch (error) {
      // 链接失败不阻断：没有依赖目录时测试会自己报「找不到模块」，比拒绝整个候选更可诊断。
      log.warn('tool.patch_candidates.staging.link_failed', {
        source,
        destination,
        error: String(ErrorMessage.of(error)),
      });
    }
    /* v8 ignore stop */
  }
}