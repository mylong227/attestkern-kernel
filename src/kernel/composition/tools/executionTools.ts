import { SketchWriteTool } from '../../adapters/tool/meta/sketchWriteTool.ts';
import { SpillReadTool } from '../../adapters/tool/meta/spillReadTool.ts';
import { BackgroundJobRegistry } from '../../adapters/tool/shell/backgroundJobRegistry.ts';
import { ShellJobTool } from '../../adapters/tool/shell/shellJobTool.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import { CodeExecutorTool } from '../../adapters/tool/code/codeExecutorTool.ts';
import { ToolGate } from '../../core/toolGate.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 代码执行器持有实时工具表。内嵌调用和自验命令分别创建门禁，沿用宿主审批与沙箱。 */
export class ExecutionTools {
  public static gate(seed: SubagentPortSeed): ToolGate {
    return new ToolGate({
      approvals: seed.approvals,
      sandbox: seed.sandbox,
      plan: seed.plan,
      planMode: seed.planMode ?? false,
      escalation: seed.escalation,
      elevatedSandbox: seed.elevatedSandbox,
      supervisor: seed.supervisor,
      rolePolicy: seed.rolePolicy,
      role: seed.role,
      ...(seed.authZenPolicy !== undefined ? { authZenPolicy: seed.authZenPolicy } : {}),
    });
  }

  public static contribute(seed: SubagentPortSeed, jobs: BackgroundJobRegistry): ToolPackage {
    return {
      id: 'execution',
      install: registry => ToolPackageInstaller.register(registry,
        new ShellJobTool(jobs),
        new CodeExecutorTool({ gate: ExecutionTools.gate(seed), tools: registry }),
        new SpillReadTool(seed.spill),
        new SketchWriteTool(seed.workspaceRoot),
      ),
    };
  }
}
