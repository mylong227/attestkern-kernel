import { lstatSync, realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { WorkflowWriteSnapshot } from '../workflowWriteSnapshot.ts';
import type { BoundedFileObserver, ConditionalFileSet } from '../../util/api/fileAccess.ts';
import type { WorkflowSkippedWrite } from './workflowSkippedWrite.ts';

/** 步骤声明的普通文件快照。读取、限额和路径身份检查与检查点恢复使用同一实现。 */
export class WorkflowWriteSnapshotCapturer {
  public constructor(
    private readonly files: ConditionalFileSet,
    private readonly observer: BoundedFileObserver,
  ) {}

  /** 不能确认的声明条目必须留痕，且不得触发部分回滚。 */
  public async capture(workspaceRoot: string, paths: readonly string[]): Promise<WorkflowWriteSnapshot> {
    const root = realpathSync(workspaceRoot);
    const skipped: WorkflowSkippedWrite[] = [];
    const targets = new Set<string>();
    const io = { files: this.files, observer: this.observer };
    for (const path of paths) {
      if (/[*?]/u.test(path)) {
        skipped.push({ path, reason: 'wildcard' });
        continue;
      }
      const absolute = resolve(root, path);
      const relPath = relative(root, absolute).split(sep).join('/');
      if (absolute !== root && !absolute.startsWith(root + sep)) {
        skipped.push({ path, reason: 'outside-workspace' });
        continue;
      }
      try {
        if (lstatSync(absolute, { throwIfNoEntry: false })?.isDirectory()) {
          skipped.push({ path, reason: 'directory' });
        } else targets.add(relPath);
      } catch {
        skipped.push({ path, reason: 'unreadable' });
      }
    }
    const entries = [...targets].map(relPath => ({ relPath, content: null }));
    try {
      const { files, identity } = await this.files.capture(root, { root, entries });
      return new WorkflowWriteSnapshot({ ...files, workspaceIdentity: identity }, skipped, io);
    } catch {
      for (const path of targets) skipped.push({ path, reason: 'unreadable' });
      return new WorkflowWriteSnapshot({ root, entries: [] }, skipped, io);
    }
  }
}
