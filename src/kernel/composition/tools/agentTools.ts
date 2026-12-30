import { AskUserTool } from '../../adapters/tool/plan/askUserTool.ts';
import { PlanPresentTool } from '../../adapters/tool/plan/planPresentTool.ts';
import { PlanReadTool } from '../../adapters/tool/plan/planReadTool.ts';
import { PlanWriteTool } from '../../adapters/tool/plan/planWriteTool.ts';
import { TodoReadTool } from '../../adapters/tool/plan/todoReadTool.ts';
import { TodoWriteTool } from '../../adapters/tool/plan/todoWriteTool.ts';
import { ReviewDiffTool } from '../../adapters/tool/verify/reviewDiffTool.ts';
import { eventFactory } from '../eventFactory.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { WorkerRegistryPort } from '../../../contracts/ports/worker/workerRegistryPort.ts';
import { DelegateTool } from '../../autonomy/tools/workflow/delegateTool.ts';
import { RunGoalTool } from '../../autonomy/tools/workflow/runGoalTool.ts';
import { RunPlanTool } from '../../autonomy/tools/workflow/runPlanTool.ts';
import { RunWorkflowTool } from '../../autonomy/tools/workflow/runWorkflowTool.ts';
import { SubagentTool } from '../../autonomy/tools/workflow/subagentTool.ts';
import { SubagentOrchestrator } from '../../subagent/subagentOrchestrator.ts';
import { DEFAULT_SUBAGENT_MAX_STEPS } from '../../subagent/install/limits.ts';
import { SimpleWorker } from '../../worker/simpleWorker.ts';
import { WorkerRegistry } from '../../worker/workerRegistry.ts';
import { WorkerOrchestrator } from '../../worker/workerOrchestrator.ts';
import { subagentRuntimeFactory } from '../subagentRuntimeFactory.ts';
import { AgentFactory } from '../../config/agentFactory.ts';
import type { CorePorts } from '../../../contracts/ports/config/corePorts.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 只有注入了工人注册表才暴露委派。派生任务继承已装饰的端口与子代步数限制。 */
export class AgentTools {
  /** 离线演示显式选择的委派端口。正常装配绝不自动安装演示 worker。 */
  public static demoWorkers(): WorkerRegistry {
    const registry = new WorkerRegistry();
    registry.register(new SimpleWorker('demo-a', `demo-a 完成任务`));
    registry.register(new SimpleWorker('demo-b', `demo-b 完成任务`));
    return registry;
  }

  public static delegate(workers: WorkerRegistryPort): ToolPackage {
    return {
      id: 'workers',
      install: registry => ToolPackageInstaller.register(registry,
        new DelegateTool(new WorkerOrchestrator(workers)),
      ),
    };
  }

  public static contribute(
    seed: SubagentPortSeed,
    planning: Pick<CorePorts, 'plan' | 'todo' | 'userResponder'>,
  ): ToolPackage {
    return {
      id: 'agent',
      install: (registry, port) => {
        const { subagent, tree, ...ports } = seed;
        const childPorts = {
          ...ports,
          childRuntime: subagentRuntimeFactory,
          requireParentVerification: true,
          tools: port,
          maxSteps: subagent.maxSteps ?? DEFAULT_SUBAGENT_MAX_STEPS,
        };
        ToolPackageInstaller.register(registry,
          new SubagentTool(new SubagentOrchestrator(childPorts, subagent, tree)),
          new RunGoalTool(childPorts, { maxIterations: seed.goalMaxIterations }, new AgentFactory()),
          new RunWorkflowTool(childPorts),
          new RunPlanTool(childPorts, planning.todo, seed.events, eventFactory),
          new TodoWriteTool(planning.todo, seed.events, eventFactory),
          new TodoReadTool(planning.todo),
          new AskUserTool(planning.userResponder, seed.events, eventFactory),
          new PlanWriteTool(planning.plan, seed.events, eventFactory),
          new PlanPresentTool(planning.plan, planning.userResponder, seed.events, eventFactory),
          new PlanReadTool(planning.plan),
          new ReviewDiffTool(seed.model),
        );
      },
    };
  }
}
