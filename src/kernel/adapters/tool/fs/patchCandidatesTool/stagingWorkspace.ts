import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ErrorMessage } from '../../../../../foundation/errorMessage.ts';
import { log } from '../../../../util/api/logging.ts';
import { WorkspaceGuard } from '../../../../util/api/workspace.ts';
import { StagingWorkspaceProvisioner } from './stagingWorkspaceProvisioner.ts';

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
  /** 隔离工作区根（临时目录）。 */
  public readonly path: string;
  /** 路径遏制（候选目标必须落在隔离根内）。 */
  private readonly guard: WorkspaceGuard;

  /**
   * @param path 已创建并复制完成的临时工作区根。
   * @param remove 递归删除暂存目录。
   */
  public constructor(path: string, private readonly remove: typeof rm = rm) {
    this.path = path;
    this.guard = new WorkspaceGuard(path);
  }

  /**
   * 复制真实工作区到临时目录（薄入口，物化规则由 {@link StagingWorkspaceProvisioner} 持有）。
   *
   * @param root 真实工作区根。
   * @returns 隔离工作区（含 cleanup）。
   */
  public static async create(root: string): Promise<StagingWorkspace> {
    return new StagingWorkspace(await new StagingWorkspaceProvisioner().provision(root));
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
      await this.remove(this.path, { recursive: true, force: true });
    } catch (error) {
      log.warn('tool.patch_candidates.staging.cleanup_failed', {
        path: this.path,
        error: String(ErrorMessage.of(error)),
      });
    }
  }
}
