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
import { EmbeddingStackAssembly } from './embeddingStackAssembly.ts';
import { ToolStackAssembler } from './toolStackAssembler.ts';

import { DEFAULT_GOAL_MAX_ITERATIONS } from '../autonomy/goalRunner.ts';

import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import { CapabilityLedger } from '../security/capabilityLedger.ts';
import { CapFlowPolicy } from '../security/capflowPolicy.ts';
import { SsrfPolicy } from '../security/ssrfPolicy.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { configBuilder } from './configBuilder.ts';
import { ConfigPathResolver } from './configPathResolver.ts';
import { CorePortsAssembler } from './corePortsAssembler.ts';
import { KernelEnv, ENV } from './kernelEnv.ts';
import { NativeTokenAccounting } from '../core/nativeTokenAccounting.ts';
import { EgressPolicy } from '../security/egressPolicy.ts';
import { MediaStackAssembler } from './mediaStackAssembler.ts';
import { MemoryStackAssembler } from './memoryStackAssembler.ts';
import { SkillStackAssembler } from './skillStackAssembler.ts';
import { SkillMdDiscovery } from '../skill/skillMdDiscovery.ts';

export type { DecisionEngineConfig } from '../../contracts/ports/config/decisionEngineConfig.ts';
export type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
export type { SelfVerifyConfig } from '../../contracts/ports/config/selfVerifyConfig.ts';
export type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
export type { ResolvedConfig };

/**
 * 配置装配器（组合根）：填默认端口，未注入的用内置实现。
 *
 * 只做**编排**，不亲自装配具体端口——四类领域装配函数各司其职（同目录顶层函数范式，与
 * `configToolRegistry.ts` 一致）：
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
    if (partial.ssrfPolicy?.networkEgress !== undefined || KernelEnv.raw(ENV.egressProxy) === '1') {
      partial = { ...partial, ssrfPolicy: { ...partial.ssrfPolicy, networkEgress: { allowedHosts: EgressPolicy.list(KernelEnv.raw(ENV.egressAllowHosts)), ...partial.ssrfPolicy?.networkEgress } } };
    }
    if (partial.longTermMemoryScope !== undefined) {
      const scope = partial.longTermMemoryScope;
      if (typeof scope !== 'string' || !scope.trim()) throw new AttestError(ErrorCode.CONFIG_ERROR, 'longTermMemoryScope 不能为空');
      partial = { ...partial, longTermMemoryScope: scope.trim() };
    }
    const authZenEvaluator = ConfigFactory.buildAuthZen(partial.authZenPolicy);
    const core = CorePortsAssembler.assembleCorePorts(partial);
    // 预算与模型族：成本预算 → 降档桥 → 模型 → 独立审查模型（装配见 {@link budgetModelParts}）。
    const { costBudget, budgetDegrade, model, reviewerModel } =
      BudgetModelAssembler.assemble(partial);
    const memory = MemoryStackAssembler.assembleMemoryStack(partial, model);
    const skills = new SkillStackAssembler(new SkillMdDiscovery(KernelEnv.raw(ENV.agentsSkills) === '1')).assemble(partial);
    const goalMaxIterations = partial.goalMaxIterations ?? DEFAULT_GOAL_MAX_ITERATIONS;
    // #S32 LSP 代码导航：配置了服务器命令才构造进程级适配器；否则 undefined（LSP 工具不注册，主循环零侵入）。
    const lsp = configBuilder.buildLsp(partial);
    // #S33 Agent 密码学身份：配置了私钥/runtimeId 才构造 Ed25519 身份；否则 undefined（agent_identity 工具不注册）。
    const identity = configBuilder.buildIdentity(partial);
    // M22 媒体抽帧栈：恒装配（GIF 路径零外部依赖，「同一台机器上 GIF 可用、视频不可用」如实降级），
    // 随种子交给工具装配层；`view_image` / `view_media` 据此注册。
    const mediaStack = MediaStackAssembler.assemble(
      partial.media,
      KernelEnv.current(),
      // 2026-11-07 审计 P1-42：`limits.media.processConcurrency` 此前校验+解析齐全但**没接线**，
      // 「配了但从不生效」。此处把已解析值显式传入（优先级：配置 > 环境变量 > 数据默认）。
      runtimeLimits.resolve(partial.limits).media.processConcurrency,
    );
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
    const seed: SubagentPortSeed = {
      ...configBuilder.seedOf(
        partial,
        core.ports.approvals,
        core.ports.sandbox,
        core.ports.events,
        core.ports.spill,
        core.ports.spiller,
        core.ports.escalation,
        core.ports.elevatedSandbox,
        memory.longTermMemory,
        costBudget,
        core.ports.plan,
        core.ports.planMode,
        core.ports.todo,
        core.ports.userResponder,
        authZenEvaluator,
      ),
      media: mediaStack,
      ssrf: ssrfOptions,
      ...(capflowAssessor !== undefined ? { capflowAssessor } : {}),
    };
    const toolStack = ToolStackAssembler.assemble(
      partial,
      seed,
      core,
      memory,
      skills,
      costBudget,
      lsp,
      identity,
    );
    // JSONL 的 location 是目录；sqlite 是库文件，不能拼 attachments（自定义存储暂不接线）。
    const attachmentSpiller = ConfigFactory.buildAttachmentSpiller(partial);
    return {
      workspaceRoot: partial.workspaceRoot,
      maxSteps: partial.maxSteps ?? 0,
      allowWorkspaceSkills: partial.allowWorkspaceSkills,
      // 2026-12-12 CR5（回归）：声明式厂商预设覆盖必须落进已解析配置——否则重基/持久化后
      // `ConfigRebase.forWorkspace` 的 `{...config}` 丢掉它，切工作区后 modelRouter 又回内建端点。
      providerPresets: partial.providerPresets,
      turnTokenBudget: partial.turnTokenBudget,
      // M57 回合成本信封（USD/回合）：基线差分读数来自 costBudget 计量桥端口。
      turnCostEnvelopeUsd: partial.turnCostEnvelopeUsd,
      // M59 能力数据流防火墙：模式与策略路径声明式透传（路径已在上面按工作区根解析 + 遏制）。
      capflow,
      // M100：共享 assessor 实例（树级台账）——Agent 优先复用，不再各自重建。
      ...(capflowAssessor !== undefined ? { capflowAssessor } : {}),
      reasoning: partial.reasoning,
      model,
      // M19-c：备用模型透传（声明未接线教训同款——此前 stepRunner 消费此字段却无任何装配点）。
      fallbackModel: partial.fallbackModel,
      // M19-e：工具看门狗透传（缺省 600000；0 = 关闭）。
      toolCallTimeoutMs: partial.toolCallTimeoutMs,
      ...(reviewerModel !== undefined ? { reviewerModel } : {}),
      storage: partial.storage,
      ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
      // 上下文与运行时旗标段（压缩三元组 / 原生记账 / live / 嵌入 / 进化 / SSRF / 遥测）。
      ...ConfigFactory.contextFlags(partial),
      // M45 校准自主性：装饰器在 corePortsAssembler 装配（enabled 才有）；执行层经本字段
      // 拿到观测口（审批拒绝/执行结果 → 校准单元）。缺省 undefined = off，零开销。
      calibratedApproval: core.calibratedApproval,
      // 「声明式原样透传」的可选段（媒体 / RBAC / A2A / 决策引擎）：语义同构，集中一处见注释。
      // 这些段此前各自被漏透传过（`media` / `a2a` / `decisionEngine` 都真出过事），故显式成组。
      ...ConfigFactory.passthroughSections(partial),
      ...(authZenEvaluator !== undefined ? { authZenEvaluator } : {}),
      tools: toolStack.tools,
      // (P4) 提示注入护栏开关：此前该字段只在 `AttestConfig` 上**声明**却**未被本
      // 装配字面量透传**；而 `ResolvedConfig extends AttestConfig` 且该字段可选 ⇒ TS 不报错、
      // 值被静默丢弃 ⇒ 护栏在生产路径上**永不可达**（第九处「声明未接线」）。
      // (D1/D2) 生效模式三态：布尔**原样透传**；**字符串必须过白名单校验**：未知取值在此抛错，
      // 而不是静默回落成 off——与「安全相关枚举必须显式校验」同一纪律。
      ...ConfigFactory.buildInjectionGuard(partial),
      runtimeTelemetry: partial.runtimeTelemetry,
      // selfVerify 透传（2026-11-01 接线收口）：runtime 侧 workflowMemory 沉淀面读
      // config.selfVerify 判定，而本字面量此前从未透传 ⇒ 沉淀面在工厂路径恒 undefined
      // （工具面读的是解析后的 policy，两处口径自此都对齐「用户显式开启」）。
      selfVerify: partial.selfVerify,
      // P0 AAT：审计记录开关与 principal 透传（漏透传同型事故已多次；显式成对写）。
      auditRecords: partial.auditRecords,
      auditPrincipal: partial.auditPrincipal,
      // P0 CTA：污点隔离模式与 step-up 端口透传（enforce 档缺端口即拒）。
      ctaMode: partial.ctaMode,
      ctaStepUp: partial.ctaStepUp,
      effectJournal: partial.effectJournal,
      mcpTasks: partial.mcpTasks,
      mcpCta: partial.mcpCta,
      delegation: partial.delegation,
      delegationSigner: partial.delegationSigner ?? seed.delegationSigner,
      delegationPrincipal: partial.delegationPrincipal,
      delegationTrust: partial.delegationTrust,
      delegationRevocations: partial.delegationRevocations,
      delegationUsage: partial.delegationUsage,
      budgetDegrade,
      goalMaxIterations,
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
    };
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
   * 上下文与运行时旗标段（压缩三元组 / 原生记账 / live / 嵌入 / 进化 / SSRF / 遥测）。
   * @param partial 未解析配置。
   * @returns 可展开进 ResolvedConfig 的分段 partial。
   */
  private static contextFlags(partial: AttestConfig): Partial<ResolvedConfig> {
    return {
      compactionMaxTokens: partial.compactionMaxTokens,
      compactionKeepRecent: partial.compactionKeepRecent,
      compactionDeterministicShrink: partial.compactionDeterministicShrink,
      // G8：token 记账是否下沉原生（**默认 false ＝ TS**）。必须在此显式透传，
      // 否则「配置里写了」而 agent 读不到——本仓已出现过九次同形态的「声明未接线」。
      // 阶段4-d-5：env 逃生口（`ATTESTKERN_NATIVE_TOKEN_ACCOUNTING=1/true`）在此启动期
      // 解析（组合根唯一 env 读取点），core 不再自行读 env；真值表单一真源 =
      // `NativeTokenAccounting` 的宽松解析（trim + 小写 + '1'/'true'）。
      nativeTokenAccounting:
        partial.nativeTokenAccounting ??
        NativeTokenAccounting.resolveFlag(KernelEnv.raw(ENV.nativeTokenAccounting)),
      fragments: partial.fragments,
      native: partial.native,
      live: partial.live ?? new CompositeLiveView([new ConsoleLiveView()]),
      // 语义嵌入端口：semanticRecall 段（或 env 别名）请求才构造（见 buildEmbeddingPort；L5 预热默认关）。
      embedding: EmbeddingStackAssembly.buildEmbeddingPort(partial.semanticRecall),
      evolution: partial.evolution,
      // (U4) RLVR 进化闭环：该字段曾被本装配字面量**漏透传**（只在 `AttestConfig` 上声明），
      // 调用方设了 `evolutionRlvr` 也被静默丢弃 ⇒「默认关、端到端未开」的机械根因；此处显式透传。
      evolutionRlvr: partial.evolutionRlvr,
      ssrfPolicy: partial.ssrfPolicy, // 配置化 SSRF 策略表（消费方：组合根 A2A / CLI 出站守卫）
    };
  }

  /**
   * 「声明式原样透传」的可选配置段：媒体抽帧 / RBAC / A2A / 决策引擎。
   *
   * ## 为什么必须在装配字面量里出现
   *
   * `build` 返回的是**逐字段列举**的字面量，而 `ResolvedConfig extends AttestConfig`
   * 且这些字段都是**可选**的 ⇒ 漏写不报错、值被静默丢弃，消费方读到的恒为 `undefined`。
   * 本仓已有多次同型事故：`a2a`（`runtime` 的 `a2a?.enabled` 恒不可达）、`evolutionRlvr`、
   * `promptInjectionGuard`，以及 2026-10 的 `decisionEngine`（见
   * `tests/unit/decisionEngineWiring.test.ts`——那条判据修补前为红）。故这四段集中在一处并**成组透传**。
   *
   * ## 为什么抽成 helper
   *
   * `build` 的函数体已贴着体量红线（`scripts/check.mjs` 的 80 行 + `checkFuncBaseline` 存量基线），
   * 再加一行即越线（2026-10-07 实测：加 6 行后 105 > 基线 99 被铁律阻断）。抽成 helper 后
   * `build` 只做编排，与 `buildCapabilityStack` / `buildInjectionGuard` 同一处置。
   *
   * ## 各段为什么要「原样」而非换成已解析形态
   *
   * 以 `media` 为例：消费方（服务端配置页 / 切换工作区重基 `ConfigRebase`）读到的 `config.media`
   * 必须还是**声明式字段**，否则「重基」会把一份烘死了旧环境的解析结果搬到新工作区；已解析的产物
   * （提取路由 + 收敛值）随种子进入工具集，不在此重复暴露。RBAC / 决策引擎同理。
   *
   * @param partial 未解析的运行配置。
   * @returns 需原样透传的段（缺省即 `undefined`，不构造任何运行时件 = 零行为变更）。
   */
  private static passthroughSections(partial: AttestConfig): Partial<AttestConfig> {
    return {
      // (F3 RBAC-lite) 角色门禁：显式透传（漏了即「配置写了却没人读」——本片判据抓到的就是它）。
      rbac: partial.rbac,
      // (U6 A2A) 此前该字段只在 `AttestConfig` 上声明、未被装配字面量透传，导致 `runtime` 的
      // `if (config.a2a?.enabled === true)` 恒不可达 ⇒ A2A 生产路径整体不可用（U6 回环实测脚本直接
      // import a2a 模块、绕过了装配层，故长期未暴露）。
      // （Laya 战略线）决策引擎：2026-10 实测的原始缺陷之一就是「引擎恒不构造且无告警」。
      // 注意：构造点在 `resolveTools(partial, …)`（读 partial），而**消费点读 ResolvedConfig**——
      // 两处都要有，缺一个就会出现「装配了但读不到配置」的半接线形态。
      decisionEngine: partial.decisionEngine,
      // 媒体段（M22 迁回）：`media` 字段此前漏透传出过事（服务端配置页 / ConfigRebase 消费），
      // 显式透传到 ResolvedConfig 保持同一纪律。
      media: partial.media,
      // (M23 断线清偿) plugin / capability 段入组透传——此前只有装配期读 partial，
      // ResolvedConfig 副本恒 undefined，应用层读 `runtime.config.plugin` 拿不到。
      plugin: partial.plugin,
      capability: partial.capability,
      // 运维限制段（2026-10-30 数据化）：HTTP/预览源的超时、连接数、体积上限。
      // 消费点读 ResolvedConfig（`cliServerCmds` 把它交给 `HttpServer`），未配置时消费方取
      // `defaults/limits.json` 出厂值 ⇒ 零配置行为与迁移前逐字一致。
      limits: partial.limits,
      // MCP 客户端服务器（M10）：原字段只在 FileConfig 上被校验、内核无消费者。
      // 现在透传到 ResolvedConfig，由 `McpServersBridge.startFromRuntime(runtime)` 连接并注册工具。
      mcpServers: partial.mcpServers,
      // 插话词表段（2026-11-07 配置化）：出厂词表在 `defaults/interjection.json`，本段承载用户
      // 逐键覆盖。消费点（core/steering 判定器接线后）读 ResolvedConfig——显式透传，
      // 否则又是「声明了却没人读得到」的半接线形态。
      interjection: partial.interjection,
      // (M63/4-d-7) 上下文策略段：组合根经 ConfigSections.of(config,'tools') 读顶层同名字段；
      // 曾在 build 字面量漏写 ⇒ hitRateFloor 门限在生产路径恒不可达（声明未接线同型事故）。
      contextPolicy: partial.contextPolicy,
      // R1 挂起协议声明式开关：消费点（ToolGate onApprovalTimeout / CapFlow / askUser 经
      // ApprovalSuspendPolicy）读 ResolvedConfig——显式透传，防止「声明未接线」同型事故。
      // 阶段4-d-5：env 兜底（`ATTESTKERN_APPROVAL_SUSPEND=1` 仅使能）在此启动期解析
      // （组合根唯一 env 读取点）；显式 true/false 仍优先于 env，语义不变。
      approvalSuspend:
        partial.approvalSuspend ?? (KernelEnv.raw(ENV.approvalSuspend) === '1' || undefined),
      authZenPolicy: partial.authZenPolicy,
      longTermMemoryScope: partial.longTermMemoryScope,
    };
  }

  /** AuthZEN 组合器装配：外部策略必须带摘要钉住，运行时只做收紧。 */
  private static buildAuthZen(config: AuthZenPolicyConfig | undefined): AuthZenPolicyEvaluator | undefined {
    if (config === undefined) return undefined;
    if (typeof config?.decisionPort?.evaluate !== 'function' || typeof config.expectedPolicyHash !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(config.expectedPolicyHash)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 需要 decisionPort.evaluate 和有效的 expectedPolicyHash');
    }
    return new AuthZenFloorPolicy(new AuthZenCoreFloor(), config.decisionPort, config);
  }

  /**
   * 装配注入护栏相关配置（P4 升档）：三态生效模式 + 弱证据处置策略 + 分级阈值覆盖。
   *
   * 从 `build` 抽出：护栏配置是一段「注释 + 条件归一化 + 透传」的独立切片，留在 `build` 字面量里
   * 会推高其函数体（门禁红线）。抽成 helper 后 `build` 只做编排、不堆字段细节。
   * （D1/D2）生效模式三态：布尔**原样透传**（`true`=enforce / `false`=off），**字符串必须过白名单校验**——
   * 未知取值在此抛错，而不是静默回落成 off（否则「配置写错」会静默退化成「护栏失效」）。
   *
   * @param partial 未解析的运行配置（读 `promptInjectionGuard` 及其升档旋钮）。
   * @returns 注入护栏相关配置片段（展开到 `build` 返回字面量）。
   */
  private static buildInjectionGuard(
    partial: AttestConfig,
  ): Pick<
    AttestConfig,
    'promptInjectionGuard' | 'promptInjectionGuardWeakPolicy' | 'promptInjectionGuardThresholds'
  > {
    return {
      // (P4) 提示注入护栏开关：此前该字段只在 `AttestConfig` 上**声明**却**未被本装配字面量透传**，
      // 导致 `agent` 读到的恒为 `undefined`（第九处「声明未接线」）。此处显式透传；缺省 `undefined` = 默认关。
      promptInjectionGuard:
        typeof partial.promptInjectionGuard === 'string'
          ? EnforcementModeResolver.modeOf(partial.promptInjectionGuard)
          : partial.promptInjectionGuard,
      // (P4 升档) 弱证据处置策略 + 分级阈值覆盖：使 `weakPolicy='observe'` 时弱证据只记不隔离（降误伤），
      // `thresholds` 可整体调「弱证据达几条才判注入」的灵敏度；缺省 undefined = 既有 enforce 语义（强弱都拦）。
      promptInjectionGuardWeakPolicy: partial.promptInjectionGuardWeakPolicy,
      promptInjectionGuardThresholds: partial.promptInjectionGuardThresholds,
    };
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
