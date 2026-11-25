import type { PluginWorkerError } from "./pluginWorkerError.ts";

/** Worker → 父进程响应。 */
export type PluginWorkerResponse =
  | {
      readonly v: 1;
      readonly session: string;
      readonly kind: 'res';
      readonly id: number;
      readonly ok: true;
      readonly result: unknown;
    }
  | {
      readonly v: 1;
      readonly session: string;
      readonly kind: 'res';
      readonly id: number;
      readonly ok: false;
      readonly error: PluginWorkerError;
    };
