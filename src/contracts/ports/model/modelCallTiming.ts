/** Measured logical model call; absent usage stays unknown. */
export interface ModelCallTiming {
  readonly startedAtMs: number;
  readonly durationMs: number;
  readonly contextMs: number;
  readonly firstChunkMs?: number;
  readonly attempts: number;
  readonly outcome: 'success' | 'error';
}
