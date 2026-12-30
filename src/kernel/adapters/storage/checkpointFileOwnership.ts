import { createHash } from 'node:crypto';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { FileSnapshotEntry } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import type { CheckpointPreview } from '../../../contracts/ports/runtime/checkpointManager/checkpointPreview.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { WriteOwnership } from '../../../foundation/writeOwnership.ts';

/** 只有检查点前像、连续写入记录和现场三个来源一致，才可确认文件回退。 */
export class CheckpointFileOwnership {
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
    for (const event of events) {
      if (event.type !== 'turn_verification') continue;
      const payload = event.payload;
      if (!Shape.isObject(payload) || payload['schemaVersion'] !== 1 ||
          !WriteOwnership.valid(payload['changes'])) {
        unknown = true;
        continue;
      }
      for (const change of payload['changes']) {
        changes.push(change);
        if (!known.has(change.path) && change.before !== change.after) gaps.add(change.path);
      }
    }
    return { changes, unknown, gaps: [...gaps] };
  }
}
