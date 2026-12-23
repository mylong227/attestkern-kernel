import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadPort } from '../../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { CostBudget } from '../../adapters/model/costBudget.ts';
import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { LspPort } from '../../../contracts/ports/tool/lsp/lspPort.ts';
import type { WorkerRegistryPort } from '../../../contracts/ports/worker/workerRegistryPort.ts';
import type { CorePorts } from '../../../contracts/ports/config/corePorts.ts';

/** 注册内置工具所需的计划、检索和可选宿主端口。 */
export interface BuiltinToolPorts extends Pick<CorePorts, 'todo' | 'plan' | 'userResponder' | 'discovery' | 'retrieval'> {
  readonly scratchpad: ScratchpadPort;
  readonly longTermMemory?: LongTermMemoryPort | undefined;
  readonly costBudget?: CostBudget | undefined;
  readonly lsp?: LspPort | undefined;
  readonly identity?: AgentIdentityPort | undefined;
  readonly workers?: WorkerRegistryPort | undefined;
}
