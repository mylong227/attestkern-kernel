
/** Worker 注册的工具：定义 + 处理器句柄。 */
export interface PluginWorkerToolRegistration {
  readonly definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: unknown;
    readonly deferred?: boolean;
  };
  readonly handler: string;
}
