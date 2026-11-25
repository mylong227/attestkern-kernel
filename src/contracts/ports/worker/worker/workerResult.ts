
/**
 * @beta
 * 子代理结果。
 */
export interface WorkerResult {
  readonly ok: boolean;
  readonly output: string;
  readonly durationMs: number;
}
