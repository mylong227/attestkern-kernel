import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';

/** Worker 启动参数构造选项。 */
export interface WorkerSpawnSpecOptions {
  /** 插件入口绝对路径。 */
  readonly entryPath: string;
  /** 插件名。 */
  readonly pluginName: string;
  /** Worker 入口。 */
  readonly workerEntry: string;
  /** 会话标识。 */
  readonly session: string;
  /** OS 沙箱（可选）。 */
  readonly sandbox?: SandboxPort;
}
