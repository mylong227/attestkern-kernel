/** A2A 1.0 任务快照；内核会话 ID 与 task ID 一一对应。 */
export interface A2aTask {
  readonly id: string;
  readonly contextId: string;
  readonly status: { readonly state: string; readonly timestamp: string; readonly message?: Readonly<Record<string, unknown>> };
  readonly history: readonly Readonly<Record<string, unknown>>[];
  readonly artifacts?: readonly Readonly<Record<string, unknown>>[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}
