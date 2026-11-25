import type { OmniHarnessRuntime } from "../../../contracts/ports/composition/omniHarnessRuntime.ts";
import type { ResolvedConfig } from "../../../contracts/ports/config/resolvedConfig.ts";
import type { StoragePort } from "../../../contracts/ports/memory/storage.ts";
import type { ModelPort } from "../../../contracts/ports/model/model.ts";
import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import type { RuntimeTelemetryPort } from "../../../contracts/ports/runtime/runtimeTelemetry.ts";
import type { Agent } from "../../core/agent.ts";
import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import type { OmniKernelMcpHandle } from "./omniKernelMcpHandle.ts";
import type { OmniKernelMcpServeHandle } from "./omniKernelMcpServeHandle.ts";
import type { OmniKernelReceiptsHandle } from "./omniKernelReceiptsHandle.ts";
import type { OmniKernelWorkbenchHandle } from "./omniKernelWorkbenchHandle.ts";

/** 构造已装配句柄所需的部件（由装配器交给构造函数，避免类反向依赖装配器）。 */
export interface OmniKernelParts {
  readonly workspaceRoot: string;
  readonly config: ResolvedConfig;
  readonly runtime: OmniHarnessRuntime;
  readonly agent: Agent;
  readonly model: ModelPort;
  readonly storage: StoragePort;
  readonly events: EventPort;
  readonly workbench?: OmniKernelWorkbenchHandle | undefined;
  readonly mcp?: OmniKernelMcpHandle | undefined;
  readonly mcpServe?: OmniKernelMcpServeHandle | undefined;
  readonly receipts?: OmniKernelReceiptsHandle | undefined;
  readonly certificatesDir?: string | undefined;
  readonly certificateSigner?: ReceiptSigner | undefined;
  readonly telemetry?: RuntimeTelemetryPort | undefined;
}
