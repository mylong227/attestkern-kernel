import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import { AgentPolicyInstaller } from '../security/install/policies.ts';
import { CompositeLiveView, ConsoleLiveView } from '../adapters/live/install/views.ts';
import { sessionStorageInstaller } from '../adapters/storage/install/session.ts';
import { BudgetModelAssembler } from './budgetModelAssembler.ts';
import { embeddingStackAssembly } from './embeddingStackAssembly.ts';
import { ToolStackAssembler } from './toolStackAssembler.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import { ToolResourceGate } from '../core/install/turn.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { LspInstaller } from './lspInstaller.ts';
import { ConfigBuilder } from './configBuilder.ts';
import { ConfigPathResolver } from './configPathResolver.ts';
import { CorePortsAssembler } from './corePortsAssembler.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { MediaStackAssembler } from './mediaStackAssembler.ts';
import { MemoryStackAssembler } from './memoryStackAssembler.ts';
import { SkillStackAssembler } from './skillStackAssembler.ts';
import { SkillMdDiscovery } from '../skill/install/registry.ts';

/** 按已校验的启动快照安装运行端口，宿主仅可补入异步装配后才就绪的端口。 */
export class RuntimeConfigInstaller {
  public constructor(
    private readonly tools: ToolStackAssembler,
    private readonly policies: AgentPolicyInstaller,
  ) {}

  public assemble(
    snapshot: ReturnType<typeof ConfigSnapshotComposer.compose>,
    ports: Pick<AttestConfig, 'events' | 'userResponder' | 'runtimeTelemetry'> = {},
  ): ResolvedConfig {
    const { startup, limits } = snapshot;
    const configBuilder = new ConfigBuilder(undefined, snapshot.modelAccess);
    const policies = this.policies.install(snapshot.legacy, startup.envSnapshot);
    const partial = Object.freeze({
      ...snapshot.legacy,
      ...snapshot.turnLimits,
      ...snapshot.agentLimits,
      native: snapshot.execution.native,
      ...snapshot.memoryConsolidation,
      ...snapshot.spillStorage,
      ...ports,
      ssrfPolicy: policies.ssrfPolicy,
    });
    const core = CorePortsAssembler.assembleCorePorts(partial, snapshot.execution, snapshot.minimumIsolation);
    // 预算与模型族：成本预算 → 降档桥 → 模型 → 独立审查模型（装配见 {@link budgetModelParts}）。
    const { costBudget, budgetDegrade, model, fallbackModel, reviewerModel } =
      BudgetModelAssembler.assemble(partial, configBuilder, snapshot.costBudget);
    const memory = MemoryStackAssembler.assembleMemoryStack(partial, model);
    const skills = new SkillStackAssembler(new SkillMdDiscovery(startup.envSnapshot[ENV.agentsSkills] === '1')).assemble(partial);
    // #S32 LSP 代码导航：配置了服务器命令才构造进程级适配器；否则 undefined（LSP 工具不注册，主循环零侵入）。
    const lsp = new LspInstaller().assemble(partial, limits.lsp);
    const { shared, identity, seed: agentSeed } = configBuilder.assembleAgents(
      partial,
      { ...core.ports, longTermMemory: memory.longTermMemory, authZenPolicy: policies.resolved.authZenEvaluator },
      costBudget,
    );
    // M22 媒体抽帧栈：恒装配（GIF 路径零外部依赖，「同一台机器上 GIF 可用、视频不可用」如实降级），
    // 随种子交给工具装配层；`view_image` / `view_media` 据此注册。
    const mediaStack = MediaStackAssembler.assemble(partial.media, startup.envSnapshot, limits.media.processConcurrency);
    const toolResourceGate = new ToolResourceGate(startup.envSnapshot);
    const seed: SubagentPortSeed = {
      ...agentSeed,
      limits,
      startup,
      toolResourceGate,
      media: mediaStack,
      ...policies.seed,
    };
    const toolStack = this.tools.assemble(partial, seed, {
      ports: core.ports, memory, skillRegistry: skills.skillRegistry, costBudget, lsp, identity,
    });
    const attachmentSpiller = sessionStorageInstaller.attachments(partial.storage);
    return ConfigSnapshotComposer.bind({
      ...shared,
      ...ConfigSnapshotComposer.declarations(partial),
      ...policies.resolved,
      model,
      fallbackModel,
      // M19-e：工具看门狗透传（缺省 600000；0 = 关闭）。
      toolCallTimeoutMs: startup.toolCallTimeoutMs,
      nativeTokenAccounting: startup.nativeTokenAccounting,
      approvalSuspend: startup.approvalSuspend,
      approvalResumeTtlMs: startup.approvalResumeTtlMs,
      ...(reviewerModel !== undefined ? { reviewerModel } : {}),
      ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
      live: partial.live ?? new CompositeLiveView([new ConsoleLiveView()]),
      ...embeddingStackAssembly.assemble(partial.semanticRecall, startup.envSnapshot),
      // M45 校准自主性：装饰器在 corePortsAssembler 装配（enabled 才有）；执行层经本字段
      // 拿到观测口（审批拒绝/执行结果 → 校准单元）。缺省 undefined = off，零开销。
      calibratedApproval: core.calibratedApproval,
      tools: toolStack.tools,
      budgetDegrade,
      lsp,
      identity,
      ...core.ports,
      ...memory,
      ...skills,
      // (Wave B · ADR-0009) 资产协议切片：显式透传（理由同 `a2a` / `evolutionRlvr`——漏透传即「声明未接线」）。
      capabilityStack: toolStack.capabilityStack,
      // (M22) 插件体系切片：`plugin.enabled !== true` 时 undefined（fail-closed，加载外部代码 opt-in）。
      pluginStack: toolStack.pluginStack,
      // (M23) 媒体抽帧栈透出：capabilities() 与宿主按此探测多模态能力。
      mediaStack,
    }, startup, toolResourceGate);
  }
}

// 同一工作区的前台和子代理共用有界的 shell 调度池。
export const runtimeConfigInstaller = new RuntimeConfigInstaller(
  new ToolStackAssembler(),
  new AgentPolicyInstaller(ConfigPathResolver.resolve),
);
