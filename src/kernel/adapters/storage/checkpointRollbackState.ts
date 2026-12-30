import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';

export interface CheckpointRollbackState {
  readonly version: 1 | 2 | 3;
  /** 仅文件恢复必须使用 v3，避免旧部署将其按联合回滚回卷。 */
  readonly mode?: 'files';
  readonly operationId?: string;
  readonly workspaceIdentity?: string;
  readonly phase: 'prepared' | 'committed';
  readonly sessionId: string;
  readonly beforeEvents: readonly SessionEvent[];
  readonly afterEvents: readonly SessionEvent[];
  readonly beforeFiles?: FileSnapshot | undefined;
  readonly afterFiles?: FileSnapshot | undefined;
}
