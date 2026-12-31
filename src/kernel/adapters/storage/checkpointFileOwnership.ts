import { createHash } from 'node:crypto';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { FileSnapshotEntry } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import type { CheckpointPreview } from '../../../contracts/ports/runtime/checkpointManager/checkpointPreview.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { WriteOwnership } from '../../../foundation/writeOwnership.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';

/** 只有检查点前像、连续写入记录和现场三个来源一致，才可确认文件回退。 */
export class CheckpointFileOwnership {
  /** 仅允许精确命中已记录的路径。实际读取时由条件文件集再次检查链接与目录身份。 */
  public static select(files: FileSnapshot | undefined, paths: readonly string[]): FileSnapshot {
    if (!files || !Array.isArray(paths) || !paths.length || paths.length > files.entries.length) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '请选择检查点中已有的文件');
    }
    const selected = new Set<string>(paths);
    const entries = files.entries.filter(entry => selected.has(entry.relPath));
    if (selected.size !== paths.length || entries.length !== selected.size ||
        new Set(entries.map(entry => entry.relPath.toLowerCase())).size !== selected.size) {
      throw new AttestError(ErrorCode.CONFLICT, '恢复范围含重复路径或未覆盖的文件');
    }
    return { ...files, entries };
  }

  /** 把还原产生的逆向写入纳入下一次归属检查，旧验证和审查不再代表当前文件。 */
  public static restoration(before: FileSnapshot, after: FileSnapshot, label: string) {
    const changes = after.entries.map((entry, i) => ({
      path: entry.relPath, before: this.fileHash(before.entries[i]!), after: this.fileHash(entry),
    })).filter(change => change.before !== change.after);
    return {
      schemaVersion: 1, operation: 'files', label, changes,
      verification: { schemaVersion: 1, state: 'stale', reason: 'files-restored' },
      review: { state: 'stale', reason: 'files-restored' },
    };
  }

  public static assess(
    actions: CheckpointPreview['entries'],
    snapshots: { target: FileSnapshot; observed: FileSnapshot | undefined },
    ownership: ReturnType<typeof CheckpointFileOwnership.inspect>,
  ): CheckpointPreview['entries'] {
    const { changes, gaps } = ownership;
    const after = new Map(snapshots.observed?.entries.map(item => [item.relPath, item]));
    const reviewed = actions.map((entry, index) => {
      const before = snapshots.target.entries[index];
      const current = after.get(entry.path);
      if (entry.action === 'skipped') return entry;
      if (before && current && !current.skipped) {
        const from = CheckpointFileOwnership.fileHash(before);
        const to = CheckpointFileOwnership.fileHash(current);
        const expected = from === to ? 'keep' : from === null ? 'would-delete' : 'would-write';
        if (entry.action === expected && (from === to ||
            WriteOwnership.covers(entry.path, { before: from, after: to }, changes))) return entry;
      }
      return { path: entry.path, action: 'conflict' as const };
    });
    return [...reviewed, ...gaps
      .map(path => ({ path, action: 'conflict' as const }))];
  }

  private static fileHash(entry: FileSnapshotEntry): string | null {
    return entry.content === null ? null : createHash('sha256')
      .update(Buffer.from(entry.content, entry.encoding ?? 'utf8')).digest('hex');
  }

  public static inspect(target: FileSnapshot, events: readonly SessionEvent[]) {
    const known = new Set(target.entries.map(entry => entry.relPath));
    const gaps = new Set<string>();
    let unknown = false;
    const changes: { path: string; before: string | null; after: string | null }[] = [];
    let boundary = target.turnBoundary;
    for (const event of events) {
      if (event.type !== 'turn_verification') continue;
      const payload = event.payload;
      if (!Shape.isObject(payload) || payload['schemaVersion'] !== 1 ||
          !WriteOwnership.valid(payload['changes'])) {
        unknown = true;
        continue;
      }
      if (boundary && payload['turnId'] === boundary.turnId) {
        // 从打点时的后像回到本回合起点，再衔接整回合差异。现文件仍须逐个匹配。
        for (const item of boundary.changes) {
          changes.push({ path: item.path, before: item.after, after: item.before });
        }
        boundary = undefined;
      }
      for (const change of payload['changes']) {
        changes.push(change);
        if (!known.has(change.path) && change.before !== change.after) gaps.add(change.path);
      }
    }
    return { changes, unknown, gaps: [...gaps] };
  }
}
