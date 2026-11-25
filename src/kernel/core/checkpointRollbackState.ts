import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { FileSnapshot } from '../../contracts/ports/tool/workspaceSnapshot.ts';

export interface CheckpointRollbackState {
  readonly version: 1;
  readonly phase: 'prepared' | 'committed';
  readonly sessionId: string;
  readonly beforeEvents: readonly SessionEvent[];
  readonly afterEvents: readonly SessionEvent[];
  readonly beforeFiles?: FileSnapshot | undefined;
  readonly afterFiles?: FileSnapshot | undefined;
}
