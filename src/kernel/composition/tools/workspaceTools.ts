import type { ToolsLimits } from '../../../contracts/ports/config/runtimeLimits/toolsLimits.ts';
import { ApplyPatchTool } from '../../adapters/tool/fs/applyPatchTool.ts';
import { EditFileTool } from '../../adapters/tool/fs/editFileTool.ts';
import { GlobTool } from '../../adapters/tool/fs/globTool.ts';
import { GrepTool } from '../../adapters/tool/fs/grepTool.ts';
import { ListDirTool } from '../../adapters/tool/fs/listDirTool.ts';
import { ReadFileTool } from '../../adapters/tool/fs/readFileTool.ts';
import { WorkspaceFileCoordinator } from '../../adapters/tool/fs/workspaceFileCoordinator.ts';
import { WriteFileTool } from '../../adapters/tool/fs/writeFileTool.ts';
import { SandboxCommandWrapper } from '../../adapters/sandbox/sandboxCommandWrapper.ts';
import { BackgroundJobRegistry } from '../../adapters/tool/shell/backgroundJobRegistry.ts';
import { ShellCommandPolicy } from '../../adapters/tool/shell/shellCommandPolicy.ts';
import { ShellInteractiveTool } from '../../adapters/tool/shell/shellInteractiveTool.ts';
import { ShellTool } from '../../adapters/tool/shell/shellTool.ts';
import { FairSessionSchedulerPool } from '../../util/concurrency/fairSessionSchedulerPool.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 同一根目录的读写工具与 shell 共用文件基线，两个 shell 入口共用命令策略。 */
export class WorkspaceTools {
  public constructor(private readonly schedulers: FairSessionSchedulerPool) {}

  public contribute(
    seed: Pick<SubagentPortSeed, 'workspaceRoot' | 'sandbox' | 'egressProxyPort'>,
    jobs: BackgroundJobRegistry,
    limits: ToolsLimits,
  ): ToolPackage {
    const coordinator = WorkspaceFileCoordinator.of(seed.workspaceRoot);
    const { ledger } = coordinator;
    // 同一工作区共用公平调度器，三个限额取自同一份启动配置。
    const shellGovernor = this.schedulers.shared(`shell:${coordinator.root}`, {
      limit: limits.shellConcurrency,
      maxQueuePerSession: limits.shellQueuePerSession,
      maxQueueTotal: limits.shellQueueTotal,
    });
    // 工具族共用同一策略实例：shell / shell_interactive 的裁决口径不漂移。
    const shellPolicy = new ShellCommandPolicy();
    // OS 级 profile（bwrap/unshare）自带命令包装；策略档没有该方法，保持原样执行。
    // 2026-12-12 CR R4/p09-1：**晚绑定**到调用期根——子代理复用同一个 shell 工具实例，
    // 但它的 `context.workspaceRoot` 是隔离工作树；装配期绑定会把子代写入按父根沙箱裁决。
    const commandWrapper =
      seed.sandbox.wrapCommand === undefined
        ? undefined
        : new SandboxCommandWrapper(seed.sandbox, seed.workspaceRoot);
    const wrapperOptions =
      commandWrapper === undefined
        ? {}
        : {
            commandWrapper: (command: string, cwd: string): string =>
              commandWrapper.wrap(command, cwd),
            commandWrapperRelease: (wrapped: string): void => commandWrapper.release(wrapped),
          };
    const shared = { policy: shellPolicy, egressProxyPort: seed.egressProxyPort, ...wrapperOptions };
    const { workspaceRoot } = seed;
    return {
      id: 'workspace',
      install: registry => ToolPackageInstaller.register(registry,
        new ShellTool({ ...shared, jobs, ledger, governor: shellGovernor }),
        new ShellInteractiveTool(shared),
        new ReadFileTool(ledger, workspaceRoot),
        new WriteFileTool(workspaceRoot, ledger),
        new EditFileTool(workspaceRoot, ledger),
        new ListDirTool(workspaceRoot),
        new ApplyPatchTool(workspaceRoot, ledger),
        new GrepTool(workspaceRoot),
        new GlobTool(workspaceRoot),
      ),
    };
  }
}
