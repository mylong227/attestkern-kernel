import type { AttestRuntime } from "../../../contracts/ports/composition/attestRuntime.ts";
import type { ResolvedConfig } from "../../../contracts/ports/config/resolvedConfig.ts";
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { ModelPort } from "../../../contracts/ports/model/model.ts";
import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import type { RuntimeTelemetryPort } from '../../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { Agent } from "../../composition/agent.ts";
import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import type { AttestKernelMcpHandle } from "./attestKernelMcpHandle.ts";
import type { AttestKernelMcpServeHandle } from "./attestKernelMcpServeHandle.ts";
import type { AttestKernelReceiptsHandle } from "./attestKernelReceiptsHandle.ts";
import type { AttestKernelWorkbenchHandle } from "./attestKernelWorkbenchHandle.ts";
import type { ModelCapabilityRow } from "../../../contracts/ports/model/capability/modelCapabilityRow.ts";

/** 构造已装配句柄所需的部件（由装配器交给构造函数，避免类反向依赖装配器）。 */
export interface AttestKernelParts {
  readonly workspaceRoot: string;
  readonly config: ResolvedConfig;
  readonly runtime: AttestRuntime;
  readonly agent: Agent;
  readonly model: ModelPort;
  /** 已配置模型的能力矩阵行（EX-01）：由装配器按配置投影，供 capabilities() 读取；不触发探测。 */
  readonly modelCapabilities?: readonly ModelCapabilityRow[] | undefined;
  readonly storage: StoragePort;
  /** 仅供启动层登记本次创建的存储。外部注入端口由宿主关闭。 */
  readonly closeStorage?: (() => void) | undefined;
  readonly requireAudit?: boolean;
  readonly events: EventPort;
  readonly workbench?: AttestKernelWorkbenchHandle | undefined;
  readonly mcp?: AttestKernelMcpHandle | undefined;
  readonly mcpServe?: AttestKernelMcpServeHandle | undefined;
  readonly receipts?: AttestKernelReceiptsHandle | undefined;
  readonly certificatesDir?: string | undefined;
  readonly certificateSigner?: ReceiptSigner | undefined;
  readonly telemetry?: RuntimeTelemetryPort | undefined;
}
