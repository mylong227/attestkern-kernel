import { RegistryToolPort } from '../../adapters/tool/registryToolPort.ts';
import { BackgroundJobRegistry } from '../../adapters/tool/shell/backgroundJobRegistry.ts';
import { ToolIndex } from '../../search/toolIndex.ts';
import { FairSessionSchedulerPool } from './fairSessionSchedulerPool.ts';
import { runtimeLimits } from '../../util/runtimeLimits.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { ExtraTool } from '../../../contracts/ports/tool/extraTool.ts';
import { ShellTestCommandRunner } from '../../adapters/tool/verify/shellTestCommandRunner.ts';
import { VerificationBudget } from '../../adapters/tool/verify/verificationBudget.ts';
import type { SelfVerifyWiring } from '../../adapters/tool/verify/selfVerifyingToolPort/selfVerifyWiring.ts';
import type { VerificationReporter } from '../../../contracts/ports/runtime/verificationReporter.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';
import { AgentTools } from './agentTools.ts';
import type { BuiltinToolPorts } from './builtinToolPorts.ts';
import type { DefaultToolsResult } from './defaultToolsResult.ts';
import { ExecutionTools } from './executionTools.ts';
import { MemoryTools } from './memoryTools.ts';
import { NetworkTools } from './networkTools.ts';
import { SupportTools } from './supportTools.ts';
import { WorkspaceTools } from './workspaceTools.ts';
import { WriteChecks } from './writeChecks.ts';

/** 组合根持有工作区调度池。注册表、后台任务和搜索索引只属于一次装配。 */
export class BuiltinTools {
  private readonly workspace: WorkspaceTools;

  public constructor(schedulers = new FairSessionSchedulerPool()) {
    this.workspace = new WorkspaceTools(schedulers);
  }

  public assemble(
    seed: SubagentPortSeed,
    ports: BuiltinToolPorts,
    options: {
      readonly extraTools?: readonly ExtraTool[] | undefined;
      readonly deferredTools?: readonly string[] | undefined;
      readonly verification?: (Pick<SelfVerifyWiring, 'configuredCommand' | 'policy' | 'verdictPredictor' | 'verdictMode' | 'verdictTrace'> & {
        readonly reporter?: VerificationReporter | undefined;
      }) | undefined;
    } = {},
  ): DefaultToolsResult {
    const registry = new RegistryToolPort();
    const index = new ToolIndex([]);
    const limits = seed.limits ?? runtimeLimits.defaults();
    const jobs = new BackgroundJobRegistry(seed.workspaceRoot);
    const packages: ToolPackage[] = [];
    if (ports.workers !== undefined) packages.push(AgentTools.delegate(ports.workers));
    packages.push(
      this.workspace.contribute(seed, jobs, limits.tools),
      NetworkTools.contribute(seed, limits),
      ExecutionTools.contribute(seed, jobs),
      AgentTools.contribute(seed, ports),
      new MemoryTools(index).contribute(seed, ports),
    );
    if (ports.costBudget !== undefined) packages.push(SupportTools.budget(ports.costBudget));
    if (seed.media !== undefined) packages.push(SupportTools.media(seed.workspaceRoot, seed.media));
    if (ports.lsp !== undefined) packages.push(WriteChecks.language(ports.lsp, seed.workspaceRoot));
    packages.push(SupportTools.governance(seed, ports.identity));
    if (options.verification !== undefined) {
      packages.push(WriteChecks.verification(seed.workspaceRoot, {
        ...options.verification,
        budget: new VerificationBudget(Date.now, seed.storage),
        runner: new ShellTestCommandRunner(seed.sandbox, ExecutionTools.gate(seed), { reporter: options.verification.reporter }),
      }));
    }
    const port = new ToolPackageInstaller(registry).install(packages);

    // 只有显式注入的工具可以替换已注册工具。替换后重新排在表尾。
    for (const extra of options.extraTools ?? []) {
      registry.unregister(extra.definition.name);
      registry.register(extra.definition, extra.handler);
    }
    // 所有内置与附加工具就绪后统一建索引，保证默认路径也能搜到后装工具。
    index.reindex(registry.list());
    if (options.deferredTools?.length) registry.markDeferred(options.deferredTools);
    return { port, registry };
  }
}
