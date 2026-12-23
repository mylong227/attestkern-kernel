import type { CostBudget } from '../../adapters/model/costBudget.ts';
import { CheckpointTool } from '../../adapters/tool/git/checkpointTool.ts';
import { BudgetStatusTool } from '../../adapters/tool/meta/budgetStatusTool.ts';
import { GitWorkspaceSnapshot } from '../../adapters/workspace/gitWorkspaceSnapshot.ts';
import { CheckpointManager } from '../../adapters/storage/checkpointManager.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import { ViewImageTool } from '../../adapters/tool/media/viewImageTool.ts';
import { ViewMediaTool } from '../../adapters/tool/media/viewMediaTool.ts';
import { AgentIdentityTool } from '../../adapters/tool/meta/agentIdentityTool.ts';
import { PolicyEvalTool } from '../../adapters/tool/meta/policyEvalTool.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 可选能力只在端口已就绪时贡献工具。检查点与回滚绑定同一个快照管理器。 */
export class SupportTools {
  public static budget(budget: CostBudget): ToolPackage {
    return {
      id: 'budget',
      install: registry => ToolPackageInstaller.register(registry, new BudgetStatusTool(budget)),
    };
  }

  public static media(workspaceRoot: string, media: NonNullable<SubagentPortSeed['media']>): ToolPackage {
    return {
      id: 'media',
      install: registry => ToolPackageInstaller.register(registry,
        new ViewImageTool(workspaceRoot),
        new ViewMediaTool({ workspaceRoot, extractor: media.extractor, options: media.options }),
      ),
    };
  }

  public static governance(
    seed: Pick<SubagentPortSeed, 'workspaceRoot' | 'storage'>,
    identity: AgentIdentityPort | undefined,
  ): ToolPackage {
    return {
      id: 'governance',
      install: registry => {
        if (identity !== undefined) ToolPackageInstaller.register(registry, new AgentIdentityTool(identity));
        ToolPackageInstaller.register(registry, new PolicyEvalTool());
        CheckpointTool.registerCheckpointTools(registry, new CheckpointManager(seed.storage, {
          snapshotter: new GitWorkspaceSnapshot(),
          workspaceRoot: seed.workspaceRoot,
        }));
      },
    };
  }
}
