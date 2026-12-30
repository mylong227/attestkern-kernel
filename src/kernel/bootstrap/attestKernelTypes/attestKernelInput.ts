import type { AttestConfig } from "../../../contracts/ports/config/attestConfig.ts";
import type { ProviderPresetConfig } from "../../../contracts/ports/config/providerPresetConfig.ts";
import type { McpServerConfig } from "../../../contracts/ports/mcp/mcpServerConfig.ts";
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { ModelPort } from "../../../contracts/ports/model/model.ts";
import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { RuntimeTelemetryPort } from '../../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { MinimumIsolation } from '../../../contracts/ports/config/minimumIsolation.ts';
import type { AttestKernelWorkbenchOptions } from './attestKernelWorkbenchOptions.ts';
import type { AttestKernelMcpOptions } from "./attestKernelMcpOptions.ts";
import type { AttestKernelMcpServeOptions } from "./attestKernelMcpServeOptions.ts";
import type { AttestKernelReceiptOptions } from "./attestKernelReceiptOptions.ts";
import type { AttestKernelTelemetryOptions } from "./attestKernelTelemetryOptions.ts";

/**
 * `AttestKernel.create()` 入参。
 *
 * 顶层字段是高频旋钮；其余全部经 `config`（`Partial<AttestConfig>`）透传——
 * 这样新增内核能力时**不需要同步改本接口**，也就不会出现「字段声明了但装配没接」。
 */
export interface AttestKernelInput {
  /** 工作区根（缺省 `process.cwd()`；工具工作区 + 沙箱白名单根）。 */
  readonly workspaceRoot?: string | undefined;
  /**
   * 模型端口（缺省 `MockModel`；真实宿主必须显式给）。
   *
   * M115 起接受**字符串快捷**：`'厂商id'`（预设缺省模型）或 `'厂商id:模型名'`（覆盖模型，
   * 模型名可含冒号——按第一个冒号切分）。解析链：`defaults/providers.json` 预设 →
   * env `<厂商id大写>_API_KEY`（需钥厂商缺 env 即 fail-closed 报错点名）→
   * 注入的 `ModelAdapterRegistry` 构造。自定义网关 / 细粒度参数仍传 `ModelPort` 实例。
   */
  readonly model?: ModelPort | string | undefined;
  /** 厂商预设覆盖（`attestkern.json` 的 `providerPresets` 同形；同 id 整条替换，新 id 追加）。 */
  readonly providerPresets?: readonly ProviderPresetConfig[] | undefined;
  /** 存储端口，默认仅保留在内存。持久化须显式注入存储适配器。 */
  readonly storage?: StoragePort | undefined;
  /** 审批端口（缺省 `DenyApproval`，fail-closed）。 */
  readonly approvals?: ApprovalPort | undefined;
  /**
   * 风险承认口令（S1，2026-12-10 审计）：`AutoApproval` × `passthrough/policy` 沙箱的组合
   * 会被装配期组合裁决（`AdapterCombinationGuard`）拒绝；受控环境显式传
   * `AdapterCombinationGuard.ACK_UNSAFE` 承认风险后放行。装配层透传给 `ConfigFactory`。
   */
  readonly riskAcknowledgement?: 'unsafe-adapter-combination' | undefined;
  /** 沙箱端口（缺省探测 OS 级隔离，探测不到落 PolicySandbox + warn）。 */
  readonly sandbox?: SandboxPort | undefined;
  /** 仅由可信宿主指定的命令执行底线，对普通和提权端口同时生效。 */
  readonly minimumIsolation?: MinimumIsolation | undefined;
  /** 单任务步数上限（缺省 0 = 不限）。 */
  readonly maxSteps?: number | undefined;
  /** 任意内核配置透传（内存 / 技能 / 预算 / 计划态 / RBAC / selfVerify / 遥测 / modelRouter…）。 */
  readonly config?: Partial<AttestConfig> | undefined;
  /** 工作台（opt-in）：`true` 或选项对象才回环启动；缺省 `false`/undefined 不监听端口。 */
  readonly workbench?: boolean | AttestKernelWorkbenchOptions | undefined;
  /** MCP 客户端服务器清单（缺省读 `config.mcpServers`）。 */
  readonly mcpServers?: readonly McpServerConfig[] | undefined;
  /** MCP 客户端选项。 */
  readonly mcp?: AttestKernelMcpOptions | undefined;
  /** MCP **服务端**发布：`true` 或缺省选项对象即回环启动；缺省（undefined/false）不发布。 */
  readonly mcpServe?: boolean | AttestKernelMcpServeOptions | undefined;
  /** 长期运行遥测：`true` 落缺省目录，或给目录/文件/端口；缺省沿用 `config.runtimeTelemetry`。 */
  readonly telemetry?: boolean | AttestKernelTelemetryOptions | RuntimeTelemetryPort | undefined;
  /** 回执：`false` 关闭；缺省（undefined/true）自动签工具回执。 */
  readonly receipts?: boolean | AttestKernelReceiptOptions | undefined;
}
