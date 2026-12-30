import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';

export interface CheckpointRollbackState {
  readonly version: 1 | 2;
  readonly operationId?: string;
  readonly workspaceIdentity?: string;
  readonly phase: 'prepared' | 'committed';
  readonly sessionId: string;
  readonly beforeEvents: readonly SessionEvent[];
  readonly afterEvents: readonly SessionEvent[];
  readonly beforeFiles?: FileSnapshot | undefined;
  readonly afterFiles?: FileSnapshot | undefined;
}
