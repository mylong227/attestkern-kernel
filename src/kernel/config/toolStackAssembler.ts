import type { CapabilityStack } from '../../contracts/ports/config/capabilityStack.ts';
import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadPort } from '../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { PluginStackHandle } from '../../contracts/ports/plugin/pluginStack/pluginStackHandle.ts';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { LspPort } from '../../contracts/ports/tool/lsp/lspPort.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { FileDecisionTraceAdapter } from '../adapters/decision/fileDecisionTraceAdapter.ts';
import { CostBudget } from '../adapters/model/costBudget.ts';
import { CachedToolPort } from '../adapters/tool/cachedToolPort.ts';
import { CapabilityMetadataTool } from '../adapters/tool/capability/capabilityMetadataTool.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/fs/workspaceFileCoordinator.ts';
import type { RegistryToolPort } from '../adapters/tool/registryToolPort.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import type { SkillRegistry } from '../skill/skillRegistry.ts';
import { CapabilityMetadataToolPort } from './capabilityMetadataToolPort.ts';
import { CapabilityStackAssembler } from './capabilityStackAssembler.ts';
import { ConfigToolRegistry } from './configToolRegistry.ts';
import type { CorePorts } from './corePortsAssembler.ts';
import { CorePortsAssembler } from './corePortsAssembler.ts';
import { MemoryStackAssembler } from './memoryStackAssembler.ts';
import { PluginStackAssembler } from './pluginStackAssembler.ts';
import { SkillStackAssembler } from './skillStackAssembler.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

export class ToolStackAssembler {
private static buildCapabilityStack(
    partial: AttestConfig,
    skillRegistry: SkillRegistry,
  ): { readonly capabilityStack: CapabilityStack | undefined } {
    return {
      capabilityStack: CapabilityStackAssembler.assemble({
        skillRegistry,
        config: partial.capability,
      }),
    };
  }

public static assemble(
    partial: AttestConfig,
    seed: SubagentPortSeed,
    core: ReturnType<typeof CorePortsAssembler.assembleCorePorts>,
    memory: ReturnType<typeof MemoryStackAssembler.assembleMemoryStack>,
    skills: ReturnType<typeof SkillStackAssembler.assembleSkillStack>,
    costBudget: CostBudget | undefined,
    lsp: LspPort | undefined,
    identity: AgentIdentityPort | undefined,
  ): {
    readonly tools: ToolPort;
    readonly capabilityStack: CapabilityStack | undefined;
    readonly pluginStack: PluginStackHandle | undefined;
  } {
    const capabilityStack = ToolStackAssembler.buildCapabilityStack(
      partial,
      skills.skillRegistry,
    ).capabilityStack;
    const wired = ToolStackAssembler.resolveTools(
      partial,
      seed,
      core.ports,
      memory.longTermMemory,
      memory.scratchpad,
      costBudget,
      lsp,
      identity,
      capabilityStack,
    );
    return { tools: wired.tools, capabilityStack, pluginStack: wired.pluginStack };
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

private static resolveTools(
    partial: AttestConfig,
    seed: SubagentPortSeed,
    ports: CorePorts,
    longTermMemory: LongTermMemoryPort,
    scratchpad: ScratchpadPort,
    costBudget: CostBudget | undefined,
    lsp: LspPort | undefined,
    identity: AgentIdentityPort | undefined,
    capabilityStack: CapabilityStack | undefined,
  ): {
    readonly tools: ToolPort;
    readonly registry: RegistryToolPort | undefined;
    readonly pluginStack: PluginStackHandle | undefined;
  } {
    // 决策引擎配置校验必须先于**一切**早退分支（2026-11-07 审计 P1-43）：
    // 宿主自备 tools 时旧实现直接 return，`decisionEngine.mode=enforce` 静默退化成
    // fail-open 且零告警。配置自相矛盾应当在装配期报错，而不是悄悄不生效。
    ToolStackAssembler.assertDecisionEngineWired(partial);
    if (partial.tools !== undefined) {
      // 宿主自备工具端口时不装配插件切片：插件工具的注册落点必须是内核裸注册表，
      // 宿主托管端口上的插件装载由宿主自行组合（PluginStackAssembler 仍可直接调用）。
      // 2026-11-07 审计 P1-46：capability_metadata 仍要有模型入口——用一个只读装饰器把
      // 「宿主清单 + 元数据工具」合成同一端口（宿主已注册同名工具则以宿主为准）。
      const metadataTool =
        capabilityStack === undefined ? undefined : new CapabilityMetadataTool(() => capabilityStack);
      return {
        tools:
          metadataTool === undefined
            ? partial.tools
            : new CapabilityMetadataToolPort(partial.tools, metadataTool),
        registry: undefined,
        pluginStack: undefined,
      };
    }
    // Wave D 尾巴（ADR-0011）：协议启用时追加只读元数据工具；**未启用即不注册**——
    // 「工具存在但调了报未启用」不如「工具根本不在清单里」诚实（模型看不到就不会去调它）。
    // 注意 `extraTools` 的既有契约是 `{ definition, handler }`（定制插口），不是工具类实例——
    // 这里做一次薄适配，执行逻辑仍只有 `CapabilityMetadataTool.handle` 一处。
    const metadataTool =
      capabilityStack === undefined ? undefined : new CapabilityMetadataTool(() => capabilityStack);
    const extraTools =
      metadataTool === undefined
        ? partial.extraTools
        : [
            ...(partial.extraTools ?? []),
            {
              definition: metadataTool.definition,
              handler: (call: ToolCall, context: ToolContext): Promise<ToolResult> =>
                metadataTool.handle(call, context),
            },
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
    const wired = ConfigToolRegistry.defaultTools(
      seed,
      extraTools,
      partial.workers,
      {
        todo: ports.todo,
        plan: ports.plan,
        userResponder: ports.userResponder,
        planMode: ports.planMode,
        scratchpad,
      },
      ports.discovery,
      ports.retrieval,
      partial.deferredTools,
      longTermMemory,
      costBudget,
      lsp,
      identity,
      ToolStackAssembler.resolveSelfVerify(partial),
      decisionEngine,
      verdictMode,
      verdictTrace,
    );
    // M22 插件切片：挂在**裸注册表**上（注册-只读视图），未开启即 undefined。
    // defaultTools 恒返回裸注册表（插件切片必须以它为落点）——不存在「registry 缺席」分支。
    const pluginStack = PluginStackAssembler.assemble(partial, wired.registry, ports.sandbox);
    // M56 确定性读缓存：toolCache.enabled 才包装饰器（失效锚点 = 协调器写代次；
    // 白名单默认读族，审批语义不变——缓存层在审批门之后的注册表出口）。
    // 2026-12-11：锚点必须与**写侧**同源——fs 写工具经 `withWrite`/`withWriteMany` 推进代次，
    // shell / shell_interactive 不经过写租约，由工具自身在命令实际派发后调用
    // `WorkspaceFileCoordinator.invalidateReadCacheOf(context.workspaceRoot)` 推进**同一个**
    // 进程级协调器（`WorkspaceFileCoordinator.of` 按根单例）。故这里读 `of(workspaceRoot)`
    // 与工具侧写的是同一实例；改动任一侧的根口径都必须同步另一侧，否则缓存会读到旧值。
    let tools: ToolPort = wired.port;
    if (partial.toolCache?.enabled === true && typeof partial.workspaceRoot === 'string') {
      tools = new CachedToolPort(
        wired.port,
        () => WorkspaceFileCoordinator.of(partial.workspaceRoot as string).generation,
        {
          ...(partial.toolCache.maxEntries !== undefined
            ? { maxEntries: partial.toolCache.maxEntries }
            : {}),
        },
      );
    }
    return { tools, registry: wired.registry, pluginStack };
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
