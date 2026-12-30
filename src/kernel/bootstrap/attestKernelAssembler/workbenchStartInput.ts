import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionView } from '../../../contracts/ports/runtime/agent/sessionView.ts';
import type { PluginStackHandle } from '../../../contracts/ports/plugin/pluginStack/pluginStackHandle.ts';
import { WorkbenchHub } from "../../workbench/workbenchHub.ts";
import type { AttestKernelWorkbenchOptions } from '../attestKernelTypes/attestKernelWorkbenchOptions.ts';

/** 工作台启动入参。 */
export interface WorkbenchStartInput {
  readonly sessionView: (sessionId: string) => Promise<SessionView>;
  readonly storage: StoragePort;
  /** `undefined` = 调用方关闭了工作台（不 listen）。 */
  readonly hub: WorkbenchHub | undefined;
  readonly options: AttestKernelWorkbenchOptions;
  readonly pluginStack: PluginStackHandle | undefined;
}
