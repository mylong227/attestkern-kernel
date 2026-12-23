import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { AuthZenPolicyConfig } from '../../contracts/ports/security/authzen/authZenPolicyConfig.ts';
import type { AuthZenPolicyEvaluator } from '../../contracts/ports/security/authzen/authZenPolicyEvaluator.ts';
import { AuthZenCoreFloor } from '../adapters/policy/authZenCoreFloor.ts';
import { AuthZenFloorPolicy } from '../adapters/policy/authZenFloorPolicy.ts';
import { CompositeLiveView } from '../adapters/live/compositeLiveView.ts';
import { ConsoleLiveView } from '../adapters/live/consoleLiveView.ts';
import { SessionAttachmentSpiller } from '../adapters/storage/sessionAttachmentSpiller.ts';
import { EnforcementModeResolver } from '../util/enforcementModeResolver.ts';
import { BudgetModelAssembler } from './budgetModelAssembler.ts';
import { embeddingStackAssembly } from './embeddingStackAssembly.ts';
import { ToolStackAssembler } from './toolStackAssembler.ts';


import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import { CapabilityLedger } from '../security/capabilityLedger.ts';
import { CapFlowPolicy } from '../security/capflowPolicy.ts';
import { SsrfPolicy } from '../security/ssrfPolicy.ts';
import { ToolResourceGate } from '../core/toolResourceGate.ts';
import { SemanticRecallConfigValidator } from './semanticRecallConfigValidator.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';
import { ConfigBuilder } from './configBuilder.ts';
import { ConfigPathResolver } from './configPathResolver.ts';
import { CorePortsAssembler } from './corePortsAssembler.ts';
import { KernelEnv, ENV } from './kernelEnv.ts';
import { egressPolicy } from '../security/egressPolicy.ts';
import { MediaStackAssembler } from './mediaStackAssembler.ts';
import { MemoryStackAssembler } from './memoryStackAssembler.ts';
import { SkillStackAssembler } from './skillStackAssembler.ts';
import { SkillMdDiscovery } from '../skill/skillMdDiscovery.ts';

export type { DecisionEngineConfig } from '../../contracts/ports/config/decisionEngineConfig.ts';
export type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
export type { SelfVerifyConfig } from '../../contracts/ports/config/selfVerifyConfig.ts';
export type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
export type { ResolvedConfig };

// 在组合根持有工具装配器，同一工作区的前台和子代理共用有界的 shell 调度池。
const toolStackAssembler = new ToolStackAssembler();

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

  private static assemblyInput(snapshot: ReturnType<typeof ConfigSnapshotComposer.compose>): AttestConfig {
    let partial: AttestConfig = snapshot.legacy;
    const env = snapshot.startup.envSnapshot;
    if (partial.ssrfPolicy?.networkEgress !== undefined || env[ENV.egressProxy] === '1') {
      // 自管代理启动后需写回端口与令牌，单独为本实例保留可写端点。
      const networkEgress = {
        allowedHosts: egressPolicy.list(env[ENV.egressAllowHosts]),
        ...partial.ssrfPolicy?.networkEgress,
      };
      partial = { ...partial, ssrfPolicy: Object.freeze({ ...partial.ssrfPolicy, networkEgress }) };
    }
    if (partial.longTermMemoryScope !== undefined) {
      const scope = partial.longTermMemoryScope;
      if (typeof scope !== 'string' || !scope.trim()) throw new AttestError(ErrorCode.CONFIG_ERROR, 'longTermMemoryScope 不能为空');
      partial = { ...partial, longTermMemoryScope: scope.trim() };
    }
    return Object.freeze(partial);
  }

  private static assemble(snapshot: ReturnType<typeof ConfigSnapshotComposer.compose>): ResolvedConfig {
    const { startup, limits } = snapshot;
    const configBuilder = new ConfigBuilder(undefined, snapshot.modelAccess);
    const partial = ConfigFactory.assemblyInput(snapshot);
    const authZenEvaluator = ConfigFactory.buildAuthZen(partial.authZenPolicy);
    const core = CorePortsAssembler.assembleCorePorts(partial);
    // 预算与模型族：成本预算 → 降档桥 → 模型 → 独立审查模型（装配见 {@link budgetModelParts}）。
    const { costBudget, budgetDegrade, model, reviewerModel } =
      BudgetModelAssembler.assemble(partial, configBuilder, snapshot.costBudget);
    const memory = MemoryStackAssembler.assembleMemoryStack(partial, model);
    const skills = new SkillStackAssembler(new SkillMdDiscovery(startup.envSnapshot[ENV.agentsSkills] === '1')).assemble(partial);
    // #S32 LSP 代码导航：配置了服务器命令才构造进程级适配器；否则 undefined（LSP 工具不注册，主循环零侵入）。
    const lsp = configBuilder.buildLsp(partial, limits.lsp);
    const { shared, identity, seed: agentSeed } = configBuilder.assembleAgents(
      partial,
      { ...core.ports, longTermMemory: memory.longTermMemory, authZenPolicy: authZenEvaluator },
      costBudget,
    );
    // M22 媒体抽帧栈：恒装配（GIF 路径零外部依赖，「同一台机器上 GIF 可用、视频不可用」如实降级），
    // 随种子交给工具装配层；`view_image` / `view_media` 据此注册。
    const mediaStack = MediaStackAssembler.assemble(partial.media, startup.envSnapshot, limits.media.processConcurrency);
    // M23 断线清偿：SSRF 策略表此前声明/校验/透传三层齐全但运行时只喂默认档——
    // 组合根解析一次随种子下发，`web_fetch` 出站校验据此核对用户配置。
    const ssrfOptions = { policy: SsrfPolicy.resolveSsrfPolicy(partial.ssrfPolicy) };
    // M100 污点跨委托传播：CapFlow assessor 在装配点**单点构造**（含树级能力台账）——
    // 同一实例进 config（Agent 复用）与 seed（子代理工厂透传），父/子/孙共享同一台账：
    // 父能力集对子可见（injected-untrusted 跨边界传播）、子 observe 感染整树（双向）。
    // off/未配置 ⇒ undefined（全链零行为变更）。路径解析见 {@link capflowOf}。
    const capflow = ConfigFactory.capflowOf(partial);
    const capflowAssessor =
      capflow?.mode !== undefined && capflow.mode !== 'off'
        ? new CapFlowPolicy(capflow.mode, capflow.policyPath, new CapabilityLedger())
        : undefined;
    const toolResourceGate = new ToolResourceGate(startup.envSnapshot);
    const seed: SubagentPortSeed = {
      ...agentSeed,
      limits,
      startup,
      toolResourceGate,
      media: mediaStack,
      ssrf: ssrfOptions,
      ...(capflowAssessor !== undefined ? { capflowAssessor } : {}),
    };
    const toolStack = toolStackAssembler.assemble(partial, seed, {
      ports: core.ports, memory, skillRegistry: skills.skillRegistry, costBudget, lsp, identity,
    });
    // JSONL 的 location 是目录；sqlite 是库文件，不能拼 attachments（自定义存储暂不接线）。
    const attachmentSpiller = ConfigFactory.buildAttachmentSpiller(partial);
    return ConfigSnapshotComposer.bind({
      ...shared,
      ...ConfigSnapshotComposer.declarations(partial),
      // M59 能力数据流防火墙：模式与策略路径声明式透传（路径已在上面按工作区根解析 + 遏制）。
      capflow,
      // M100：共享 assessor 实例（树级台账）——Agent 优先复用，不再各自重建。
      ...(capflowAssessor !== undefined ? { capflowAssessor } : {}),
      model,
      // M19-e：工具看门狗透传（缺省 600000；0 = 关闭）。
      toolCallTimeoutMs: startup.toolCallTimeoutMs,
      nativeTokenAccounting: startup.nativeTokenAccounting,
      approvalSuspend: startup.approvalSuspend,
      ...(reviewerModel !== undefined ? { reviewerModel } : {}),
      ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
      // 实时视图与语义嵌入需要装配，声明字段已从快照选择。
      ...ConfigFactory.contextFlags(partial),
      // M45 校准自主性：装饰器在 corePortsAssembler 装配（enabled 才有）；执行层经本字段
      // 拿到观测口（审批拒绝/执行结果 → 校准单元）。缺省 undefined = off，零开销。
      calibratedApproval: core.calibratedApproval,
      ...(authZenEvaluator !== undefined ? { authZenEvaluator } : {}),
      tools: toolStack.tools,
      // 布尔值保留兼容语义，字符串必须为已知安全档位。
      promptInjectionGuard: typeof partial.promptInjectionGuard === 'string'
        ? EnforcementModeResolver.modeOf(partial.promptInjectionGuard)
        : partial.promptInjectionGuard,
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

  /**
   * CapFlow 段解析（R4/p07-6）。
   *
   * `capflow.policyPath` 与 `plugin.dir` 同一口径：相对路径按 `workspaceRoot` 解析 + 工作区
   * 遏制（旧实现是 cwd 基准、零遏制）。解析结果同时写回 `capflow`（进 ResolvedConfig），
   * 使 Agent 直接构造路径读到同一绝对路径。
   * @param partial 未解析配置。
   * @returns 已解析的 capflow 段；未配置时原样返回 undefined。
   * @throws ConfigError 相对策略路径越出工作区。
   */
  private static capflowOf(partial: AttestConfig): AttestConfig['capflow'] {
    if (partial.capflow?.policyPath === undefined) return partial.capflow;
    return {
      ...partial.capflow,
      policyPath: ConfigPathResolver.resolve(
        'capflow.policyPath',
        partial.capflow.policyPath,
        partial.workspaceRoot,
      ),
    };
  }

  /**
   * 装配实时观察与语义嵌入端口。
   * @param partial 未解析配置。
   * @returns 可展开进 ResolvedConfig 的分段 partial。
   */
  private static contextFlags(partial: AttestConfig) {
    const semanticRecall = Object.freeze({
      mode: SemanticRecallConfigValidator.requested(partial.semanticRecall) ? 'on' as const : 'off' as const,
    });
    return {
      live: partial.live ?? new CompositeLiveView([new ConsoleLiveView()]),
      // 语义嵌入端口：semanticRecall 段（或 env 别名）请求才构造（见 buildEmbeddingPort；L5 预热默认关）。
      semanticRecall,
      embedding: embeddingStackAssembly.buildEmbeddingPort(semanticRecall),
    } satisfies Partial<ResolvedConfig>;
  }

  /** AuthZEN 组合器装配：外部策略必须带摘要钉住，运行时只做收紧。 */
  private static buildAuthZen(config: AuthZenPolicyConfig | undefined): AuthZenPolicyEvaluator | undefined {
    if (config === undefined) return undefined;
    if (typeof config?.decisionPort?.evaluate !== 'function') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 需要 decisionPort.evaluate 和有效的 expectedPolicyHash');
    }
    const policy = new AuthZenFloorPolicy(new AuthZenCoreFloor(), config.decisionPort, config);
    if (!policy.optionsValid) throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 档位或 expectedPolicyHash 非法');
    return policy;
  }

  /**
   * 构建附件内存外置器（仅 JSONL 文件型存储；sqlite 的 location 是库文件，不能拼目录）。
   * @param partial 未解析的运行配置。
   * @returns 外置器；非 JSONL 存储或没有 location 时为 undefined。
   */
  private static buildAttachmentSpiller(
    partial: AttestConfig,
  ): SessionAttachmentSpiller | undefined {
    if (partial.storage?.name !== 'jsonl' || partial.storage.location === undefined) {
      return undefined;
    }
    return new SessionAttachmentSpiller(partial.storage.location);
  }
}

export type { ExtraTool } from '../../contracts/ports/tool/extraTool.ts';

// 成本预算（#S29）：设正数硬预算时构造单例，`BudgetedModel` 与 `budget_status` 工具共享
// （含子代同一实例）。非正数 / 未设置即关闭。
// 注（2026-09-21）：本段原为 JSDoc 却**没有任何声明跟随其后**（悬空注释）。悬空 JSDoc 会被
// **下一个**声明吸收——文档工具/编辑器会把这段说明挂到别的头上，是实打实的误挂隐患。
// 故降级为普通注释，内容一字未删。
