import type { CompletionGate } from '../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';

/** 同一次长任务在开场、检查和落盘时共用状态。 */
export interface LongHorizonPort {
  begin(prompt: string, recorder: SessionRecorder, sessionId: string): boolean;
  finish(sessionId: string, recorder: SessionRecorder, signal?: AbortSignal): Promise<void>;
  checklistCommand?(sessionId: string): string | undefined;
  checklistFor(sessionId: string, inner?: CompletionGate, lastFailure?: (sessionId: string) => string | undefined): CompletionGate | undefined;
}
