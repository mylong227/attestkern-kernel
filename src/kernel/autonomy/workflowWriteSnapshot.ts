import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { WorkflowWriteSnapshotCapturer } from './workflowWriteSnapshot/workflowWriteSnapshotCapturer.ts';
import type { FileSnapshot } from "./workflowWriteSnapshot/fileSnapshot.ts";
import type { WorkflowRestoreReport } from "./workflowWriteSnapshot/workflowRestoreReport.ts";
import type { WorkflowSkippedWrite } from "./workflowWriteSnapshot/workflowSkippedWrite.ts";
export type { FileSnapshot } from "./workflowWriteSnapshot/fileSnapshot.ts";
export type { WorkflowRestoreReport } from "./workflowWriteSnapshot/workflowRestoreReport.ts";
export type { WorkflowSkippedReason } from "./workflowWriteSnapshot/workflowSkippedReason.ts";
export type { WorkflowSkippedWrite } from "./workflowWriteSnapshot/workflowSkippedWrite.ts";

/**
 * 工作流步骤的**声明写集**快照/回滚（2026-10-29，A5 回滚；R4/p09-4 留痕收口）。
 *
 * 只处理 `WorkflowStep.writes` 显式声明的**文件**：目录 / 通配符 / 越界 / 读不到的条目
 * **跳过并如实留痕**（`skipped` 列表带机读原因，调用方进 `workflow.step.rollback` 日志），
 * 不做 worktree 级隔离——那是另一层结构改造。回滚是「尽力而为」：单文件失败会记入
 * `skipped`，但绝不掩盖原始步骤错误。
 */
export class WorkflowWriteSnapshot {
  /** 捕获时的文件快照。 */
  private readonly entries: readonly FileSnapshot[];
  /** 捕获期被跳过的声明条目（如实留痕）。 */
  private readonly skippedWrites: readonly WorkflowSkippedWrite[];

  /** @param entries 捕获的文件快照。 @param skipped 捕获期跳过的声明条目。 */
  public constructor(entries: readonly FileSnapshot[], skipped: readonly WorkflowSkippedWrite[]) {
    this.entries = entries;
    this.skippedWrites = skipped;
  }

  /**
   * 捕获声明写集。
   * @param workspaceRoot 工作区根（绝对路径）。
   * @param paths 步骤声明的相对路径。
   * @returns 快照；无有效路径时返回空快照（跳过项仍在 `skipped` 里）。
   */
  public static capture(workspaceRoot: string, paths: readonly string[]): WorkflowWriteSnapshot {
    const captured = new WorkflowWriteSnapshotCapturer().capture(workspaceRoot, paths);
    return new WorkflowWriteSnapshot(captured.entries, captured.skipped);
  }

  /**
   * 回滚到快照（存在则恢复内容，原本不存在则删除）。
   *
   * `restored` 只计**真的写了/删了**的条目：原本不存在且确实没被创建、或读不到内容的条目
   * 计入 `skipped`（旧实现把它们也算成 restored，日志因此虚高）。
   * @returns 回滚报告（真正恢复数 + 全部跳过项）。
   */
  public restore(): WorkflowRestoreReport {
    const skipped: WorkflowSkippedWrite[] = [...this.skippedWrites];
    let restored = 0;
    for (const entry of this.entries) {
      try {
        if (entry.existed) {
          if (entry.content === undefined) {
            skipped.push({ path: entry.path, reason: 'missing-content' });
            continue;
          }
          mkdirSync(dirname(entry.path), { recursive: true });
          writeFileSync(entry.path, entry.content);
          restored += 1;
          continue;
        }
        if (existsSync(entry.path)) {
          rmSync(entry.path, { force: true });
          restored += 1;
        }
        // 原本不存在且确实没被创建：什么都没做，不计 restored、也不记跳过（不是缺陷）。
      } catch {
        // 单文件回滚失败不阻断其它文件；如实登记，调用方以 warn 记录。
        skipped.push({ path: entry.path, reason: 'restore-failed' });
      }
    }
    return { restored, skipped };
  }

  /** 快照条目数（观测/测试）。 */
  public get size(): number {
    return this.entries.length;
  }

  /** 捕获期跳过项（目录/通配符/越界/读不到）。 */
  public get skipped(): readonly WorkflowSkippedWrite[] {
    return this.skippedWrites;
  }
}
