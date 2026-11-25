import type { PluginWorkerError } from "./pluginWorkerError.ts";

/** 父进程 → Worker 能力响应。 */
export interface PluginWorkerCapabilityResponse {
  readonly v: 1;
  readonly session: string;
  readonly kind: 'capres';
  readonly id: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: PluginWorkerError;
}
