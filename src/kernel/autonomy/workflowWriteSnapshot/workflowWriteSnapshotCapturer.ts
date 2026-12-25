import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { FileSnapshot } from './fileSnapshot.ts';
import type { WorkflowSkippedWrite } from './workflowSkippedWrite.ts';
import type { CapturedWorkflowWrite } from './capturedWorkflowWrite.ts';

/**
 * 工作流步骤声明写集的快照采集器。
 *
 * 只处理显式声明的**文件**路径：通配符、目录、越界与不可读条目跳过并如实留痕，
 * 不制造「已快照」的假象。快照句柄负责回滚；本类只负责读取与分类。
 */
export class WorkflowWriteSnapshotCapturer {
  /**
   * 捕获声明写集。
   *
   * @param workspaceRoot 工作区根（绝对路径）。
   * @param paths 步骤声明的相对路径。
   * @returns 捕获结果：文件快照与跳过留痕（无有效路径时快照为空，跳过项仍在 `skipped` 里）。
   */
  public capture(workspaceRoot: string, paths: readonly string[]): CapturedWorkflowWrite {
    const root = resolve(workspaceRoot);
    const entries: FileSnapshot[] = [];
    const skipped: WorkflowSkippedWrite[] = [];
    const seen = new Set<string>();
    for (const relative of paths) {
      // 通配符无法静态快照：如实登记而不是假装处理过。
      if (/[*?]/u.test(relative)) {
        skipped.push({ path: relative, reason: 'wildcard' });
        continue;
      }
      const absolute = resolve(root, relative);
      // 防越界：声明路径不得解析到工作区外；同一路径的相对/绝对写法只记一次。
      if (absolute !== root && !absolute.startsWith(root + sep)) {
        skipped.push({ path: relative, reason: 'outside-workspace' });
        continue;
      }
      if (seen.has(absolute)) continue;
      seen.add(absolute);
      try {
        if (!existsSync(absolute)) {
          entries.push({ path: absolute, existed: false });
          continue;
        }
        if (statSync(absolute).isDirectory()) {
          skipped.push({ path: relative, reason: 'directory' });
          continue;
        }
        entries.push({ path: absolute, existed: true, content: readFileSync(absolute) });
      } catch {
        // 读不到就不纳入快照（不制造"回滚到半截"的假象），但必须留痕。
        skipped.push({ path: relative, reason: 'unreadable' });
      }
    }
    return { entries, skipped };
  }
}
