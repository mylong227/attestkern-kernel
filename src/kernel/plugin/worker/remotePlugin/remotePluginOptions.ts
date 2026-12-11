import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { RemotePluginRestartPolicy } from "./remotePluginRestartPolicy.ts";

/** 远程插件构造选项。 */
export interface RemotePluginOptions {
  /** 插件名（清单 name）。 */
  readonly name: string;
  /** 入口绝对路径。 */
  readonly entryPath: string;
  /** 版本（握手/诊断）。 */
  readonly version?: string;
  /** 清单声明的权限（由 PluginManager 的 PermissionGate 再校验）。 */
  readonly permissions?: readonly string[];
  /** 激活超时（毫秒）。 */
  readonly activationTimeoutMs?: number;
  /** 工具调用超时（毫秒）。 */
  readonly callTimeoutMs?: number;
  /** Worker 入口覆盖（测试用）。 */
  readonly workerEntry?: string;
  /** 能力 broker 的 fs scope（缺省 process.cwd()）。 */
  readonly workspaceRoot?: string;
  /** OS 沙箱（缺省从 `port.sandbox` 取；有 wrapCommand 时启用）。 */
  readonly sandbox?: SandboxPort;
  /** 崩溃重启退避；缺省 3 次（0/`false` 关闭）。 */
  readonly restart?: RemotePluginRestartPolicy | false;
  /** 是否强制 OS 沙箱（缺省 true；`ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX=0` 可关）。 */
  readonly requireOsSandbox?: boolean;
}
