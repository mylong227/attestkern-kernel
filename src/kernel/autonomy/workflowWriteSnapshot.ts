import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { FileSnapshot } from '../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { WriteOwnership } from '../../foundation/writeOwnership.ts';
import type { BoundedFileObserver, ConditionalFileSet } from '../util/api/fileAccess.ts';
import type { WorkflowRestoreReport } from './workflowWriteSnapshot/workflowRestoreReport.ts';
import type { WorkflowSkippedWrite } from './workflowWriteSnapshot/workflowSkippedWrite.ts';

/** 一次派发的前像与成功写入凭据。任何未确认的变化都会阻止整批恢复。 */
export class WorkflowWriteSnapshot {
  private readonly changes: Parameters<typeof WriteOwnership.covers>[2][number][] = [];
  private readonly stamps = new Map<string, string>();
  private uncertain = false;

  public constructor(
    private readonly baseline: FileSnapshot,
    public readonly skipped: readonly WorkflowSkippedWrite[],
    private readonly io: { readonly files: ConditionalFileSet; readonly observer: BoundedFileObserver },
  ) {}

  /** 文件集身份仅用于比较历史产物，不能代替宿主对当前业务效果的确认。 */
  public revision(): string | undefined {
    if (this.skipped.length || !this.size) return undefined;
    return createHash('sha256').update(JSON.stringify(this.baseline)).digest('hex');
  }

  public get size(): number {
    return this.baseline.entries.length;
  }

  /** 每次成功写入后采集当时的文件身份。 */
  public recordWrite(change: Parameters<typeof WriteOwnership.covers>[2][number]): void {
    if (this.uncertain) return;
    if (!WriteOwnership.valid([change]) || this.changes.length >= 4096
      || !this.baseline.entries.some(entry => entry.relPath === change.path)) {
      this.uncertain = true;
      return;
    }
    try {
      this.stamps.set(change.path, this.stamp(change.path));
      this.changes.push({ path: change.path, before: change.before, after: change.after });
    } catch {
      this.uncertain = true;
    }
  }

  /** 内核写入凭据来自子会话的验证事件，不能从失败后读取的文件内容推断。 */
  public observe(events: readonly SessionEvent[]): void {
    for (const event of events) {
      if (event.type !== 'turn_verification') continue;
      const payload = event.payload;
      if (!payload || typeof payload !== 'object' || !('changes' in payload) || !WriteOwnership.valid(payload.changes)) {
        this.uncertain = true;
        return;
      }
      for (const change of payload.changes) this.recordWrite(change);
    }
  }

  private stamp(path: string): string {
    const stat = lstatSync(join(this.baseline.root, path), { bigint: true, throwIfNoEntry: false });
    return stat ? this.io.observer.identity(stat) : 'absent';
  }

  /** 同一条件文件操作负责有界读取、整批预检与原子替换前再次核对。 */
  public async restore(): Promise<WorkflowRestoreReport> {
    const { root, entries } = this.baseline;
    if (!entries.length) return { restored: 0, skipped: this.skipped };
    const pending = (reason: 'conflict' | 'restore-failed'): WorkflowRestoreReport => ({
      restored: 0, skipped: [...this.skipped, ...entries.map(entry => ({ path: entry.relPath, reason }))],
    });
    if (this.skipped.length || this.uncertain) return pending('conflict');
    const digest = (content: string | null): string | null =>
      content === null ? null : createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex');
    try {
      const { files, identity } = await this.io.files.capture(root, this.baseline);
      for (const [index, entry] of files.entries.entries()) {
        const path = entry.relPath;
        const initial = entries[index]!;
        if (!this.stamps.has(path) && initial.content === entry.content) continue;
        const range = { before: digest(initial.content), after: digest(entry.content) };
        if (this.stamps.get(path) !== this.stamp(path) || !WriteOwnership.covers(path, range, this.changes)) {
          return pending('conflict');
        }
      }
      const batch = this.io.files.changes(files, files, this.baseline);
      await this.io.files.replace(root, batch.target, { ...batch.expected, identity });
      return { restored: batch.target.entries.length, skipped: [] };
    } catch {
      return pending('restore-failed');
    }
  }
}
