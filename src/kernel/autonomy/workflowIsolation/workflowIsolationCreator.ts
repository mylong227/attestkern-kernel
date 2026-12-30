import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { AttestHome } from '../../util/api/home.ts';
import { WorkflowIsolation } from '../workflowIsolation.ts';
import { BoundedFileObserver } from '../../util/api/fileAccess.ts';

/**
 * 工作流 git worktree 的隔离创建服务。
 *
 * 负责临时根解析、空目录分配、git 仓库校验与 `worktree add --detach`；
 * 创建失败时清理临时目录并抛出带原因的错误。隔离句柄的提交/丢弃由
 * {@link WorkflowIsolation} 自身管理。
 */
export class WorkflowIsolationCreator {
  /**
   * 创建隔离 worktree。
   * @param repoRoot 主工作区（必须是 git 仓库根，避免路径门禁与补丁根目录不一致）。
   * @returns 隔离句柄。
   * @throws AttestError 非 git 仓库 / worktree 创建失败。
   */
  public create(repoRoot: string): WorkflowIsolation {
    const tempRoot = AttestHome.tmpRoot();
    mkdirSync(tempRoot, { recursive: true });
    const temp = mkdtempSync(join(tempRoot, 'attestkern-wf-'));
    // git worktree add 要求目标不存在或为空；mkdtemp 已建空目录，先删掉让 git 自己建。
    rmSync(temp, { recursive: true, force: true });
    const isolation = new WorkflowIsolation(temp, repoRoot, new BoundedFileObserver());
    try {
      isolation.initializeGit();
    } catch (error) {
      rmSync(temp, { recursive: true, force: true });
      throw error;
    }
    return isolation;
  }
}
