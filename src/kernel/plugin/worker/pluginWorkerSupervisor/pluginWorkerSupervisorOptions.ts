import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { WorkerCapabilityBroker } from "../workerCapabilityBroker.ts";

/** Supervisor 构造选项。 */
export interface PluginWorkerSupervisorOptions {
  /** 插件名（仅用于日志与握手）。 */
  readonly pluginName: string;
  /** 插件入口绝对路径。 */
  readonly entryPath: string;
  /** 插件版本（握手用）。 */
  readonly pluginVersion?: string;
  /** RemotePlugin 的批准快照，启动和重启都须先核对真实导出。 */
  readonly approvedPermissions?: readonly string[];
  /** Worker 入口（测试可注入；缺省同目录 `pluginWorkerMain.mjs`）。 */
  readonly workerEntry?: string;
  /** 激活超时（毫秒，默认 10s）。 */
  readonly activationTimeoutMs?: number;
  /** 单次工具调用超时（毫秒，默认 30s）。 */
  readonly callTimeoutMs?: number;
  /** 能力 broker（缺省一律拒绝）。 */
  readonly broker?: WorkerCapabilityBroker;
  /** OS 沙箱（可选；有 `wrapCommand` 时 Worker 经它启动）。 */
  readonly sandbox?: SandboxPort;
}
