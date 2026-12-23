import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadPort } from '../../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { RetrievalPort } from '../../../contracts/ports/retrieval/retrievalPort.ts';
import type { ToolDiscoveryPort } from '../../../contracts/ports/tool/toolDiscoveryPort.ts';
import { RecallTool } from '../../adapters/tool/memory/recallTool.ts';
import { RememberTool } from '../../adapters/tool/memory/rememberTool.ts';
import { MemoryDirectoryTool } from '../../adapters/tool/memory/memoryDirectoryTool.ts';
import { MemorySearchTool } from '../../adapters/tool/memory/memorySearchTool.ts';
import { ScratchpadTool } from '../../adapters/tool/memory/scratchpadTool.ts';
import { ToolSearchTool } from '../../adapters/tool/meta/toolSearchTool.ts';
import { ToolIndex } from '../../search/toolIndex.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 搜索持有实时列表，后装的扩展和插件工具也能被发现。 */
export class MemoryTools {
  public constructor(private readonly index: ToolIndex) {}

  public contribute(
    seed: Pick<SubagentPortSeed, 'workspaceRoot' | 'longTermMemoryScope' | 'storage'>,
    ports: {
      readonly discovery: ToolDiscoveryPort;
      readonly retrieval: RetrievalPort;
      readonly scratchpad: ScratchpadPort;
      readonly longTermMemory?: LongTermMemoryPort | undefined;
    },
  ): ToolPackage {
    return {
      id: 'memory',
      install: registry => {
        ToolPackageInstaller.register(registry,
          new ToolSearchTool(this.index, ports.discovery, () => registry.list()),
          new MemorySearchTool(ports.retrieval, seed.storage),
        );
        if (ports.longTermMemory !== undefined) {
          ToolPackageInstaller.register(registry,
            new RememberTool(ports.longTermMemory, seed.longTermMemoryScope),
            new RecallTool(ports.longTermMemory, seed.longTermMemoryScope),
          );
        }
        ToolPackageInstaller.register(registry,
          new MemoryDirectoryTool(seed.workspaceRoot),
          new ScratchpadTool(ports.scratchpad),
        );
      },
    };
  }
}
