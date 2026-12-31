import { createHash } from 'node:crypto';
import type { CheckpointMeta } from '../../../contracts/ports/runtime/checkpointManager/checkpointMeta.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Jcs } from '../../../foundation/jcs.ts';

/** 检查点目录的稳定排序、存储键与内容身份。预览和执行使用相同的绑定规则。 */
export class CheckpointCatalog {
  public static compareTimestampAsc(a: CheckpointMeta, b: CheckpointMeta): number {
    return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0;
  }

  /** 同一会话的所有标签共用索引键和迁移锁。 */
  public static indexKey(sessionId: string): string {
    return `checkpoint_index:${sessionId}`;
  }

  public static checkpointKey(sessionId: string, label: string, alternate = false): string {
    return `checkpoint:${sessionId}:${label}${alternate ? ':next' : ''}`;
  }

  public static digest(key: string, payload: unknown): string {
    return 'v1:' + createHash('sha256').update(Jcs.serialize({ key, payload })).digest('hex');
  }

  public static scope(binding: string, head: readonly SessionEvent[], confirmation: {
    readonly previewId: string; readonly paths?: readonly string[] | undefined;
  }): string {
    const { previewId, paths } = confirmation;
    return this.digest(binding, [paths ? 'files' : 'rollback', previewId, head, paths ?? null]);
  }
}
