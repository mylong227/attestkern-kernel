import type { CapabilityStack } from '../../contracts/ports/config/capabilityStack.ts';
import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import type { PluginStackHandle } from '../../contracts/ports/plugin/pluginStack/pluginStackHandle.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import { FileDecisionTraceAdapter } from '../adapters/decision/fileDecisionTraceAdapter.ts';
import type { BuiltinToolPorts } from '../composition/tools/builtinToolPorts.ts';
import { CachedToolPort } from '../adapters/tool/cachedToolPort.ts';
import { CapabilityMetadataTool } from '../adapters/tool/capability/capabilityMetadataTool.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/fs/workspaceFileCoordinator.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { CapabilityMetadataToolPort } from './capabilityMetadataToolPort.ts';
import { CapabilityStackAssembler } from './capabilityStackAssembler.ts';
import { BuiltinTools } from '../composition/tools/builtinTools.ts';
import type { CorePorts } from './corePortsAssembler.ts';
import type { MemoryStack } from './memoryStackAssembler.ts';
import { PluginStackAssembler } from './pluginStackAssembler.ts';
import type { SkillStack } from './skillStackAssembler/skillStack.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 组合宿主端口或内置工具包，并将插件及只读缓存接到对应的入口。 */
export class ToolStackAssembler {
  public constructor(private readonly builtins = new BuiltinTools()) {}

  public assemble(
    partial: AttestConfig,
    seed: SubagentPortSeed,
    services: {
      readonly ports: Pick<CorePorts, 'todo' | 'plan' | 'userResponder' | 'discovery' | 'retrieval' | 'sandbox'>;
      readonly memory: Pick<MemoryStack, 'longTermMemory' | 'scratchpad'>;
      readonly skillRegistry: SkillStack['skillRegistry'];
      readonly costBudget: BuiltinToolPorts['costBudget'];
      readonly lsp: BuiltinToolPorts['lsp'];
      readonly identity: BuiltinToolPorts['identity'];
    },
  ): {
    readonly tools: ToolPort;
    readonly capabilityStack: CapabilityStack | undefined;
    readonly pluginStack: PluginStackHandle | undefined;
  } {
    const { ports, memory, skillRegistry, costBudget, lsp, identity } = services;
    const capabilityStack = CapabilityStackAssembler.assemble({ skillRegistry, config: partial.capability });
    // 自备工具也必须先验证决策引擎，避免 enforce 缺少执行端口时静默退化。
    ToolStackAssembler.assertDecisionEngineWired(partial);
    const metadataTool = capabilityStack === undefined ? undefined : new CapabilityMetadataTool(() => capabilityStack);
    if (partial.tools !== undefined) {
      // 宿主自备工具端口时不装配插件切片：插件工具的注册落点必须是内核裸注册表，
      // 宿主托管端口上的插件装载由宿主自行组合（PluginStackAssembler 仍可直接调用）。
      // 2026-11-07 审计 P1-46：capability_metadata 仍要有模型入口——用一个只读装饰器把
      // 「宿主清单 + 元数据工具」合成同一端口（宿主已注册同名工具则以宿主为准）。
      return {
        tools: metadataTool === undefined ? partial.tools : new CapabilityMetadataToolPort(partial.tools, metadataTool),
        capabilityStack,
        pluginStack: undefined,
      };
    }
    const extraTools: AttestConfig['extraTools'] = metadataTool === undefined
      ? partial.extraTools
      : [
          ...(partial.extraTools ?? []),
          { definition: metadataTool.definition, handler: (call, context) => metadataTool.handle(call, context) },
        ];
    // 决策引擎：off/缺省零行为；shadow 仅观测、enforce 回灌 noul 预判（质量信号，全程 fail-open）。
    // 实现由调用方经 `decisionEnginePort` 注入（内核不再内置厂商绑定实现，`adapters/laya` 已迁出）。
    const decisionEngine = partial.decisionEnginePort;
    const decisionMode = partial.decisionEngine?.mode;
    const verdictMode =
      decisionEngine !== undefined && (decisionMode === 'enforce' || decisionMode === 'shadow')
        ? decisionMode
        : undefined;
    // trace 埋点（§34.7 ①）：引擎生效且未显式关 trace 时落盘配对样本供离线 RLCD 校准（fail-open 由适配器内部吞掉写入异常）。
    const verdictTrace =
      verdictMode !== undefined && (partial.decisionEngine?.trace ?? true)
        ? new FileDecisionTraceAdapter(partial.workspaceRoot)
        : undefined;
    const policy = ToolStackAssembler.resolveSelfVerify(partial);
    const wired = this.builtins.assemble(seed, {
      todo: ports.todo,
      plan: ports.plan,
      userResponder: ports.userResponder,
      discovery: ports.discovery,
      retrieval: ports.retrieval,
      scratchpad: memory.scratchpad,
      longTermMemory: memory.longTermMemory,
      costBudget,
      lsp,
      identity,
      workers: partial.workers,
    }, {
      extraTools,
      deferredTools: partial.deferredTools,
      verification: policy === undefined ? undefined : {
        policy, verdictPredictor: decisionEngine, verdictMode, verdictTrace,
      },
    });
    // 插件注册和回收始终落在未装饰的原表上。
    const pluginStack = PluginStackAssembler.assemble(partial, wired.registry, ports.sandbox);
    // M56 确定性读缓存：toolCache.enabled 才包装饰器（失效锚点 = 协调器写代次；
    // 白名单默认读族，审批语义不变——缓存层在审批门之后的注册表出口）。
    // 2026-12-11：锚点必须与**写侧**同源——fs 写工具经 `withWrite`/`withWriteMany` 推进代次，
    // shell / shell_interactive 不经过写租约，由工具自身在命令实际派发后调用
    // `WorkspaceFileCoordinator.invalidateReadCacheOf(context.workspaceRoot)` 推进**同一个**
    // 进程级协调器（`WorkspaceFileCoordinator.of` 按根单例）。故这里读 `of(workspaceRoot)`
    // 与工具侧写的是同一实例；改动任一侧的根口径都必须同步另一侧，否则缓存会读到旧值。
    let tools: ToolPort = wired.port;
    const workspaceRoot = partial.workspaceRoot;
    if (partial.toolCache?.enabled === true && typeof workspaceRoot === 'string') {
      tools = new CachedToolPort(
        wired.port,
        () => WorkspaceFileCoordinator.of(workspaceRoot).generation,
        {
          ...(partial.toolCache.maxEntries !== undefined
            ? { maxEntries: partial.toolCache.maxEntries }
            : {}),
        },
      );
    }
    return { tools, capabilityStack, pluginStack };
  }

  private static assertDecisionEngineWired(partial: AttestConfig): void {
    if (
      partial.decisionEnginePort === undefined &&
      partial.decisionEngine !== undefined &&
      partial.decisionEngine.mode !== 'off'
    ) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED,
        `decisionEngine.mode 非 off，但未注入 decisionEnginePort：内核不内置决策引擎实现，` +
          `请注入实现（例如应用仓库里的 LayaDecisionEngine），或把 mode 设为 off。`,
      );
    }
  }

  private static resolveSelfVerify(partial: AttestConfig): SelfVerifyPolicy | undefined {
    const cfg = partial.selfVerify;
    if (cfg === undefined || cfg.enabled !== true || typeof partial.workspaceRoot !== 'string') {
      return undefined;
    }
    return SelfVerifyPolicy.forWorkspace(partial.workspaceRoot, {
      ...(cfg.command !== undefined ? { command: cfg.command } : {}),
      ...(cfg.cooldownMs !== undefined ? { cooldownMs: cfg.cooldownMs } : {}),
      ...(cfg.maxRunsPerSession !== undefined ? { maxRunsPerSession: cfg.maxRunsPerSession } : {}),
      ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
      ...(cfg.maxOutputBytes !== undefined ? { maxOutputBytes: cfg.maxOutputBytes } : {}),
      ...(cfg.maxDigestLines !== undefined ? { maxDigestLines: cfg.maxDigestLines } : {}),
    });
  }
}
