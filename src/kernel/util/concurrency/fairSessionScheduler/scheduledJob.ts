
/** 排队中的任务。 */
export interface ScheduledJob {
  readonly sessionId: string;
  readonly seq: number;
  readonly start: number;
  readonly finish: number;
  readonly task: () => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  settled: boolean;
  signal?: AbortSignal | undefined;
  onAbort?: (() => void) | undefined;
  timer?: ReturnType<typeof setTimeout> | undefined;
}
