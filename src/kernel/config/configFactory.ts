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
import { KernelEnv } from './kernelEnv.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { MediaStackAssembler } from './mediaStackAssembler.ts';
import { MemoryStackAssembler } from './memoryStackAssembler.ts';
import { SkillStackAssembler } from './skillStackAssembler.ts';
import { SkillMdDiscovery } from '../skill/install/registry.ts';

export type { DecisionEngineConfig } from '../../contracts/ports/config/decisionEngineConfig.ts';
export type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
export type { SelfVerifyConfig } from '../../contracts/ports/config/selfVerifyConfig.ts';
export type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
export type { ResolvedConfig };

// 在组合根持有工具装配器，同一工作区的前台和子代理共用有界的 shell 调度池。
const toolStackAssembler = new ToolStackAssembler();
const agentPolicies = new AgentPolicyInstaller(ConfigPathResolver.resolve);

/**
 * 配置装配器（组合根）：填默认端口，未注入的用内置实现。
 *
 * 具体端口由各领域装配器提供，包括工具包及以下各栈：
 * `assembleCorePorts`（基础设施）、`assembleMemoryStack`（长期记忆栈 + 知识算子）、
 * `SkillStackAssembler`（技能 / 能力算子栈）、`assembleSpark`（燧内核）。
 * 本类负责确定装配顺序（记忆封包必须先于蒸馏器 / 燧内核，保证单一状态源）、
 * 构造成本预算与模型，并把各切片拼成 `ResolvedConfig`。
 */
export class ConfigFactory {
  /**
   * 构造完整配置。
   * @param partial 未解析的运行配置（用户注入优先，缺省落内置实现）。
   * @returns 全部端口已填默认实现的 `ResolvedConfig`。
   */
  public static build(partial: AttestConfig): ResolvedConfig {
    const env = KernelEnv.capture();
    return KernelEnv.withSnapshot(env, () => {
      const snapshot = ConfigSnapshotComposer.compose(partial, env);
      return ConfigFactory.assemble(snapshot);
    });
  }

  private static assemble(snapshot: ReturnType<typeof ConfigSnapshotComposer.compose>): ResolvedConfig {
    const { startup, limits } = snapshot;
    const configBuilder = new ConfigBuilder(undefined, snapshot.modelAccess);
    const policies = agentPolicies.install(snapshot.legacy, startup.envSnapshot);
    const partial = Object.freeze({ ...snapshot.legacy, ssrfPolicy: policies.ssrfPolicy });
    const core = CorePortsAssembler.assembleCorePorts(partial, snapshot.execution);
    // 预算与模型族：成本预算 → 降档桥 → 模型 → 独立审查模型（装配见 {@link budgetModelParts}）。
    const { costBudget, budgetDegrade, model, reviewerModel } =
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
    const toolStack = toolStackAssembler.assemble(partial, seed, {
      ports: core.ports, memory, skillRegistry: skills.skillRegistry, costBudget, lsp, identity,
    });
    const attachmentSpiller = sessionStorageInstaller.attachments(partial.storage);
    return ConfigSnapshotComposer.bind({
      ...shared,
      ...ConfigSnapshotComposer.declarations(partial),
      ...policies.resolved,
      model,
      // M19-e：工具看门狗透传（缺省 600000；0 = 关闭）。
      toolCallTimeoutMs: startup.toolCallTimeoutMs,
      nativeTokenAccounting: startup.nativeTokenAccounting,
      approvalSuspend: startup.approvalSuspend,
      ...(reviewerModel !== undefined ? { reviewerModel } : {}),
      ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
      live: partial.live ?? new CompositeLiveView([new ConsoleLiveView()]),
      ...embeddingStackAssembly.assemble(partial.semanticRecall),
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

export type { ExtraTool } from '../../contracts/ports/tool/extraTool.ts';

// 成本预算（#S29）：设正数硬预算时构造单例，`BudgetedModel` 与 `budget_status` 工具共享
// （含子代同一实例）。非正数 / 未设置即关闭。
// 注（2026-09-21）：本段原为 JSDoc 却**没有任何声明跟随其后**（悬空注释）。悬空 JSDoc 会被
// **下一个**声明吸收——文档工具/编辑器会把这段说明挂到别的头上，是实打实的误挂隐患。
// 故降级为普通注释，内容一字未删。
