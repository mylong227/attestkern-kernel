
/** 能力调用（Worker → 父）。 */
export interface PluginWorkerCapabilityCall {
  readonly capability: string;
  readonly method: string;
  readonly params: unknown;
}
