import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { EvolutionController, PromotionLedgerPort, SkillRestorePlan } from '../../contracts/ports/runtime/evolution.ts';
import type { SupervisorPort } from '../../contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { SkillRegistryPort } from '../../contracts/ports/skill/skillRegistryPort.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { WorkflowMemoryStore } from '../adapters/memory/workflowMemoryStore.ts';
import { ReviewDiffTool } from '../adapters/tool/verify/reviewDiffTool.ts';
import { ShellTestCommandRunner } from '../adapters/tool/verify/shellTestCommandRunner.ts';
import { TurnCompletionGateFactory } from '../adapters/tool/verify/turnCompletionGateFactory.ts';
import { ApprovalSuspendPolicy } from '../core/approvalSuspendPolicy.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { ENV, KernelEnv } from '../config/kernelEnv.ts';
import { ContextPolicyConfigValidator } from '../config/contextPolicyConfigValidator.ts';
import { RetrievalContextConfigValidator } from '../config/retrievalContextConfigValidator.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import { CtaAttestationBuilder } from '../security/ctaAttestationBuilder.ts';
import { ConformalSnapshotIds } from '../security/conformalSnapshotIds.ts';
import { ContextTaintEvaluator } from '../security/contextTaintEvaluator.ts';
import { DelegationChainVerifier } from '../security/delegationChainVerifier.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import { sharedRepoMapEnginePool } from '../context/repoMap/repoMapEnginePool.ts';
import { FilesystemInstructionReader } from '../context/projectInstructions/filesystemInstructionReader.ts';
import {
  ProjectInstructionsLoader,
  DEFAULT_INSTRUCTIONS_TTL_MS,
  MAX_INSTRUCTIONS_CACHE_KEYS,
} from '../context/projectInstructions/projectInstructionsLoader.ts';
import { Container } from '../core/container.ts';
import { MUTATING_TOOLS, ToolGate } from '../core/toolGate.ts';
import { ToolResourceGate } from '../core/toolResourceGate.ts';
import { BucketedCandidateArchive } from '../evolution/bucketedCandidateArchive.ts';
import { EliteReentryDiscovery } from '../evolution/eliteReentryDiscovery.ts';
import { EvolutionKernel } from '../evolution/evolutionKernel.ts';
import { EvolutionSignalCollector } from '../evolution/evolutionSignalCollector.ts';
import { HashChainPromotionLedger } from '../evolution/hashChainPromotionLedger.ts';
import { RlvrController } from '../evolution/rlvrController.ts';
import { TwistDiscoveryEngine } from '../evolution/twistDiscoveryEngine.ts';
import { NativeBackend } from '../native/nativeBackend.ts';
import { PathSuggestion } from '../adapters/tool/fs/pathSuggestion.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/fs/workspaceFileCoordinator.ts';
import { GitWorkspaceSnapshot } from '../adapters/workspace/gitWorkspaceSnapshot.ts';
import { ContextCacheReadoutLedger } from '../observability/contextCacheReadoutLedger.ts';
import { ToolResultBudgetLedger } from '../observability/toolResultBudgetLedger.ts';
import { CacheHitRateWatch } from '../observability/cacheHitRateWatch.ts';
import { RbacPolicy } from '../security/rbacPolicy.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
import { SkillPreapprovalLedger } from '../security/skillPreapprovalLedger.ts';
import { EgressPolicy } from '../security/egressPolicy.ts';
import { EgressProxy } from '../adapters/sandbox/egressProxy.ts';
import { EgressProxyLauncher } from '../adapters/sandbox/egressProxyLauncher.ts';
import { NetworkEgressGuard } from '../adapters/sandbox/networkEgressGuard.ts';
import { MoireComposer } from '../skill/moireComposer.ts';
import type { MoireOptions } from '../../contracts/ports/skill/moireOptions.ts';
import type { Skill } from '../../contracts/ports/skill/skill.ts';
import { SupervisorKernel } from '../supervisor/supervisorKernel.ts';
import { log } from '../util/logger.ts';
import { ToolIntentPolicy } from '../util/toolIntentPolicy.ts';
import { ServiceKeys } from './serviceKeys.ts';
import { AuditRecorderFactory } from '../receipts/auditRecorder/auditRecorderFactory.ts';
import { AuthorizationLedgerFactory } from '../receipts/authorizationLedger/authorizationLedgerFactory.ts';
import { McpToolObserverFactory } from './mcpToolObserverFactory.ts';
import { McpCtaContext } from './mcpCtaContext.ts';
import { DefaultHostFacade } from './defaultHostFacade.ts';
import { RetrievalContextSupplyFactory } from './retrievalContextSupplyFactory.ts';
import { RepoMapInjectorFactory } from './repoMapInjectorFactory.ts';

/**
 * Runtime —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class Runtime {
  /**
   * 由配置装配出运行时。
   * 注：`supervisor` 为可选覆盖项（不属 ResolvedConfig 持久字段）：传入则用之，否则默认构造生产级
   * SupervisorKernel。eval / 基准 harness 可传 no-op 监督内核以纯测 agent 能力、剥离生产安全降级噪声。
   *
   * 注意：live / embedding 默认值（ConsoleLiveView 组合视图、本地 ONNX 嵌入适配器）由组合根
   * `ConfigFactory.build` 装配注入，本函数不再直接 import adapters（保持 core 层零适配器依赖）。
   */
  public static async createRuntime(
    config: ResolvedConfig & { supervisor?: SupervisorPort },
  ): Promise<AttestRuntime> {
    const container = Runtime.coreContainerOf(config);
    const supervisor =
      config.supervisor ?? new SupervisorKernel({ hazardousTools: MUTATING_TOOLS });
    // (F3 RBAC-lite) 角色门禁：仅配置显式开启时注入，缺省跳过；校验已保证"开了必给 role"，无需兜隐式默认（静默提权源）。
    const rolePolicy = Runtime.rolePolicyOf(config);
    // R7：技能预授权台账（SEP-2640），runtime 级单实例按会话分桶；其余门禁不变。
    const skillPreapproval = new SkillPreapprovalLedger();
    const intentPolicyMode = ToolIntentPolicy.modeOf(KernelEnv.raw(ENV.intentPolicy));
    const gate = new ToolGate({
      intentPolicy: new ToolIntentPolicy(intentPolicyMode),
      approvals: config.approvals,
      sandbox: config.sandbox,
      plan: config.plan,
      planMode: config.planMode,
      escalation: config.escalation,
      elevatedSandbox: config.elevatedSandbox,
      supervisor,
      rolePolicy,
      role: config.rbac?.enabled === true ? config.rbac.role : undefined,
      skillPreapproval,
      // R1 一等 interrupt/resume：声明式 `approvalSuspend` 或 `ATTESTKERN_APPROVAL_SUSPEND=1` 时审批
      // 等待超时改为抛挂起（回合以 interrupted 收尾，宿主经 resumeSuspended 注入结论续跑）。
      // 缺省 deny 行为不变；判定单一出口见 ApprovalSuspendPolicy（config 显式值优先于 env）。
      onApprovalTimeout: ApprovalSuspendPolicy.enabled(config) ? 'suspend' : 'deny',
      ...(config.authZenEvaluator !== undefined ? { authZenPolicy: config.authZenEvaluator } : {}),
    });
    // U4：启用时构造可验证门禁 + RLVR 控制器（详见 evolutionOf），缺省关。
    const evolutionController: EvolutionController | undefined = Runtime.evolutionOf(config);
    // R2 出口代理档：`ATTESTKERN_EGRESS_PROXY=1` 时启动本地白名单 CONNECT 代理并回填端口——
    // shell / shell_interactive 子进程环境经 seed（egressProxyPort）注入 HTTPS_PROXY。
    // 缺省不启动（guard 档，行为不变）；启动失败 fail-closed 整体抛错（静默降档 = 假隔离）。
    const egressProxyPort = await Runtime.egressProxyPortOf(config);
    if (egressProxyPort > 0) {
      if (config.ssrfPolicy?.networkEgress !== undefined) config.ssrfPolicy.networkEgress.proxyPort = egressProxyPort;
    }
    const verificationRunner = new ShellTestCommandRunner(config.sandbox, gate);
    // R4/p08-3：repo-map 释放闭包装配期 retain(+1)，dispose 归零才 clear(root)；非本池返回 no-op。
    const releaseRepoMapContext = sharedRepoMapEnginePool.retain(
      config.repoMapContext,
      config.workspaceRoot,
    );
    // 阶段2：指令加载器 owner=Runtime，reader 注入、TTL 缓存随 dispose 关闭。
    const projectInstructionsLoader = new ProjectInstructionsLoader(
      new FilesystemInstructionReader(32 * 1024).read,
      DEFAULT_INSTRUCTIONS_TTL_MS,
      MAX_INSTRUCTIONS_CACHE_KEYS,
    );
    // 阶段4-d-7：配置校验器启动期 resolve 一次；命中率观测器由组合根构造（阈值同源）。
    const resolvedContextPolicy = Runtime.contextPolicyOf(config);
    const cacheHitRateWatch = Runtime.cacheWatchOf(resolvedContextPolicy);
    const runtime: AttestRuntime = {
      projectInstructionsLoader,
      ...Runtime.policyPortsOf(intentPolicyMode),
      ...(cacheHitRateWatch !== undefined ? { cacheHitRateWatch } : {}),
      config,
      auditRecorderFactory: new AuditRecorderFactory(), // 3.2-b 审计 / 3.2-c 授权台账 / 3.4-c3-c MCP 观察者 / 4-d-3 检索供给四工厂由组合根装配
      authorizationLedgerFactory: new AuthorizationLedgerFactory(),
      mcpToolObserverFactory: new McpToolObserverFactory(),
      retrievalContextSupplyFactory: new RetrievalContextSupplyFactory(config.model),
      repoMapInjectorFactory: new RepoMapInjectorFactory(),
      mcpCtaContext: new McpCtaContext(), host: new DefaultHostFacade(), // 3.4-c3-e/f：CTA 上下文 + 宿主能力门面，owner=Runtime
      flags: RuntimeFlags.fromProcess(KernelEnv.current()), // 阶段1/M1：组合根唯一读取点，核心不再各自重读 env
      envSnapshot: Object.freeze({ ...KernelEnv.current() }), // 阶段2步骤4子项3：启动期冻结，core 不再自行取 env
      // 4-d-6-a/b：校验器启动期 resolve 一次；内置安全类四窄端口由组合根装配，core 只认端口。
      contextPolicy: resolvedContextPolicy,
      retrievalContextPolicy: RetrievalContextConfigValidator.resolve(ConfigSections.of(config, 'tools').retrievalContext),
      taintEvaluator: new ContextTaintEvaluator(),
      ctaAttestationBuilder: new CtaAttestationBuilder(),
      delegationChain: new DelegationChainVerifier(),
      conformalSnapshotId: new ConformalSnapshotIds(),
      model: config.model,
      tools: config.tools,
      storage: config.storage,
      events: config.events,
      sandbox: config.sandbox,
      approvals: config.approvals,
      escalation: config.escalation,
      elevatedSandbox: config.elevatedSandbox,
      gate,
      skillPreapproval,
      verificationRunner,
      toolResourceGate: new ToolResourceGate(KernelEnv.current()),
      // CR3：checkpoint 回滚日志的文件侧恢复需快照端口；core 不反向依赖 adapters，
      // 故由组合根注入同源实现（Agent.resume 用）。
      workspaceSnapshot: new GitWorkspaceSnapshot(),
      supervisor,
      spiller: config.spiller,
      ...(config.attachmentSpiller !== undefined
        ? { attachmentSpiller: config.attachmentSpiller }
        : {}),
      discovery: config.discovery,
      retrieval: config.retrieval,
      container,
      // R32：失败自纠建议器（ENOENT 族注入工作区近似候选，JS/native 统一增强点）。
      failureAdvisor: new PathSuggestion(),
            // R10-R12：native 路径放行 fs 三工具时注入**账本解析器**（P1-3 审查修复：按当前内核根
      // 动态取账本——子代理 worktree 场景固定主根账本会让预检/补记落错实例）。
      native: config.native
        ? NativeBackend.tryCreate((root) => WorkspaceFileCoordinator.of(root).ledger)
        : undefined,
      turnDiff: config.turnDiffTracker,
      hooks: config.hooks,
      longTermMemory: config.longTermMemory,
      memoryExtractor: config.memoryExtractor,
      // P4：自动 workflow memory（仅自验证开启时启用；成功轨迹沉淀 + 下一回合召回）。
      workflowMemory:
        config.selfVerify?.enabled === true
          ? new WorkflowMemoryStore(config.workspaceRoot)
          : undefined,
      // #B3 web：live 默认组合视图由 ConfigFactory 装配（内置 ConsoleLiveView，TTY 实时刷新）；serve 模式下 CLI 再注入 WebLiveView 广播给 Web UI，实现同一份增量多端呈现。
      // config.live 非空则优先（用户自定义则仅用其，绕过内置组合）。
      live: config.live,
      // U3 混合检索：semanticRecall 段（或 env 别名）请求时由 ConfigFactory 构造本地 ONNX 嵌入适配器
      // （懒加载，首次 embed 才下载模型），结果经 config.embedding 注入。缺省 undefined → 纯 BM25，零破坏、零开销。
      embedding: config.embedding,
      evolution: evolutionController,
      // P5 自动降档：预算计量桥成的只读端口，透传给 StepRunnerDeps（core 消费点）。
      budgetDegrade: config.budgetDegrade,
      // M64 prompt cache 一等公民：内核级读数台账（Agent 回合收尾写、哨兵 context 分区读）。
      contextCacheReadout: new ContextCacheReadoutLedger(),
      // M94 统一工具结果预算读数：回合级台账（Agent 回合收尾写、哨兵 context 分区读）。
      toolResultBudgetReadout: new ToolResultBudgetLedger(),
      // A1 回合完成闸门：组合根注入实现（core 只认端口 `CompletionGateFactory`），口径见其模块头。
      completionGateFactory: (ctx) => TurnCompletionGateFactory.of(ctx, verificationRunner),
      // VER-06（2026-10-21）：reviewer 默认注入，完成声明且有 diff 时跑一次干净上下文审查。
      // 默认 advisory；`ATTESTKERN_REVIEW_BLOCK=1` 阻断；`ATTESTKERN_REVIEW=off|0` 关闭；
      ...Runtime.reviewerField(config),
      // 生命周期收尾（2026-11-10）：LSP 等常驻子进程由运行时统一释放，直接 `await Runtime.createRuntime()` 的嵌入方也能关干净（幂等，onceDisposer 保证多次 dispose 只关一次）；R2 proxy 档的代理在同一个幂等闭包里一并 stop。
      // R4/p08-3：repo-map **先 acquire 再 release**——旧实现把 `retain(...)` 当成释放动作调完就丢：既让 `owned.clear(root)` 永不发生（最后一个用户离开时清该根语料缓存），又让 users 表随每次 dispose +1（长驻宿主反复 create/close 时无界增长）。
      dispose: Runtime.onceDisposer(
        () => config.lsp,
        releaseRepoMapContext,
        async () => {
          await Runtime.stopEgress(config);
          projectInstructionsLoader.close();
        },
      ),
    } as AttestRuntime;
    try {
      Runtime.installFetchGuard(config);
    } catch (error) {
      // 装配尾部失败也不泄漏已取得的上下文占用（释放闭包幂等，重复调用无副作用）。
      releaseRepoMapContext();
      throw error;
    }
    return runtime;
  }

  /**
   * 构造幂等释放器（同一运行时重复调用只释放一次）。
   * @param lspOf 取 LSP 端口的访问器（延迟读取，允许装配后注入）。
   * @param releaseContext 上下文释放（repo-map 等）。
   * @param extra 附加释放步骤（R2 代理 stop 等；同闭包幂等）。
   * @returns 释放函数。
   */
  /**
   * 阶段4-d-7：意图模式快照与策略快照构建端口（组合根装配）。
   * @param mode 已解析的意图策略模式。
   * @returns 端口字段。
   */
  private static policyPortsOf(mode: ReturnType<typeof ToolIntentPolicy.modeOf>) {
    return {
      intentPolicyMode: mode,
      policySnapshotBuilder: { build: (input: Parameters<typeof PolicySnapshotBuilder.build>[0]) => PolicySnapshotBuilder.build(input) },
      calibrationUnitsJournal: new CalibrationUnitsJournal(),
    };
  }

  /**
   * 核心端口注册（组合根装配）：仅注册模型/工具/存储/事件/沙箱/审批六个基础端口。
   * @param config 已解析配置。
   * @returns 注册完毕的容器。
   */
  private static coreContainerOf(config: ResolvedConfig): Container {
    const container = new Container();
    container.register(ServiceKeys.model, config.model);
    container.register(ServiceKeys.tools, config.tools);
    container.register(ServiceKeys.storage, config.storage);
    container.register(ServiceKeys.events, config.events);
    container.register(ServiceKeys.sandbox, config.sandbox);
    container.register(ServiceKeys.approvals, config.approvals);
    return container;
  }

  /**
   * 阶段4-d-7：上下文策略段启动期解析一次（组合根唯一校验点），供 core 与观测端口共用。
   * @param config 已解析配置。
   * @returns 不可变解析快照。
   */
  private static contextPolicyOf(config: ResolvedConfig) {
    return ContextPolicyConfigValidator.resolve(ConfigSections.of(config, 'tools').contextPolicy);
  }

  /**
   * 阶段4-d-7：命中率坍塌观测器按生效门限构造；门限未配置则不构造（观测关闭）。
   * @param policy 已解析的上下文策略快照。
   * @returns 观测端口或 undefined。
   */
  private static cacheWatchOf(policy: ReturnType<typeof Runtime.contextPolicyOf>) {
    const floor = policy.cacheGuard.hitRateFloor;
    return floor === undefined ? undefined : new CacheHitRateWatch(floor * 100);
  }

  private static onceDisposer(
    lspOf: () => ResolvedConfig['lsp'],
    releaseContext: () => void,
    extra?: () => Promise<void>,
  ): () => Promise<void> {
    let pending: Promise<void> | undefined;
    return (): Promise<void> => {
      pending ??= (async (): Promise<void> => {
        try {
          await lspOf()?.shutdown();
        } finally {
          releaseContext();
          await extra?.();
        }
      })();
      return pending;
    };
  }

  /**
   * 进化控制器装配（createRuntime 的抽出段）：U4 RLVR 闭环（或 GEE Kernel 七环）优先，
   * 缺省回退 config.evolution 注入。启用前提：evolutionRlvr.enabled 且技能注册表在位。
   * @param config 已解析配置。
   * @returns 进化控制器；未启用为 undefined。
   */
  private static evolutionOf(
    config: ResolvedConfig & { supervisor?: SupervisorPort },
  ): EvolutionController | undefined {
    if (config.evolutionRlvr?.enabled !== true || config.skillRegistry === undefined) {
      return config.evolution;
    }
    // （GEE Kernel v1）`evolutionRlvr.kernel === true` 时改走 EvolutionKernel 七环编排（ADR-0008）：
    // 信号 → 档案 → 级联 → 门禁 → 台账 → 晋升 → 观测；实现同一 EvolutionController 端口，关掉即回本路径。
    if (config.evolutionRlvr.kernel === true) {
      return Runtime.assembleKernelEvolution(config);
    }
    return RlvrController.createRlvrEvolutionController({
      skills: config.skillRegistry.list(),
      compose: (a, b, o) => config.skillRegistry.composeByTwist(a, b, o),
      model: config.model,
      maxCandidates: config.evolutionRlvr.maxCandidates,
      samplesPerPrompt: config.evolutionRlvr.samplesPerPrompt,
      minReward: config.evolutionRlvr.minReward,
      verifyCommand: config.evolutionRlvr.verifyCommand,
      verifyCodeFileExtension: config.evolutionRlvr.verifyCodeFileExtension,
      minGain: config.evolutionRlvr.minGain,
      autoRun: config.evolutionRlvr.autoRun === true,
      // 晋升回调接线（2026-10-01 审计）：进化闭环的前六环都是真实现，唯独 `onPromote`
      // 在生产装配里从未传入 —— 于是「评估通过」之后什么都不发生，闭环断在最后一米。
      // 此处把晋升真正落进技能注册表，使晋升后的技能能被主循环的技能稀疏化器选中。
      onPromote: (candidate) => {
        const registry = config.skillRegistry;
        if (registry === undefined) {
          return;
        }
        // 用 `replace` 而非 `register`：候选在「莫尔转角组合」阶段可能已入册，
        // 重复 `register` 会抛「技能重复注册」，反把一次合法晋升变成运行时异常。
        registry.replace(candidate.skill);
        log.info('evolution.promoted', {
          skill: candidate.skill.name,
          source: candidate.source,
        });
      },
    }).controller;
  }

  /**
   * 独立审查注入字段（VER-06，2026-10-21）。
   *
   * 默认注入；`ATTESTKERN_REVIEW=off|0` 显式关闭；`config.reviewerModel`（由
   * `ATTESTKERN_REVIEW_MODEL` 命中 modelRouter entry 得到）优先于主模型。
   * @param config 已解析配置。
   * @returns 含 `reviewer` 的运行时片段；关闭时为空对象。
   */
  private static reviewerField(
    config: ResolvedConfig,
  ): Pick<AttestRuntime, 'reviewer'> | Record<string, never> {
    const value = KernelEnv.raw(ENV.review);
    if (value === 'off' || value === '0') return {};
    return { reviewer: new ReviewDiffTool(config.reviewerModel ?? config.model) };
  }

  /**
   * 按配置装配 RBAC 策略（未开启返回 undefined ⇒ 第三道门不存在）。
   *
   * 目录必须包含**运行时实际注册的工具**（MCP / 插件 / 动态工具），否则 RBAC 会把它们
   * 一律判成"未登记"并拒绝（连 admin 的 `*` 也救不回来）；内建常量仍并入，覆盖当前被
   * plan 模式过滤掉、但确实已登记的工具。
   *
   * 2026-11-11 审计 P2：本方法在 `Runtime.createRuntime` 里执行，早于 `pluginStack.loadInstalled()`
   * 与 `McpServersBridge.startFromRuntime` —— 构造期快照必然看不到这些工具。故改为
   * **提供器**（每次裁决重新求值）：注册表是同一个 `config.tools` 实例，晚注册的工具立刻可见。
   * @param config 已解析配置
   * @returns 策略实例或 undefined
   */
  private static rolePolicyOf(config: ResolvedConfig): RbacPolicy | undefined {
    if (config.rbac?.enabled !== true) return undefined;
    return new RbacPolicy({
      toolCatalog: () => [
        ...new Set([
          ...Object.values(TOOL_NAMES),
          ...config.tools.list().map((definition) => definition.name),
        ]),
      ],
      ...(config.rbac.roles !== undefined ? { roles: config.rbac.roles } : {}),
    });
  }

  /**
   * R2 proxy 档端口解析：`ATTESTKERN_EGRESS_PROXY=1` 时按 env 白名单（`ATTESTKERN_EGRESS_ALLOW_HOSTS` /
   * `ATTESTKERN_EGRESS_ALLOW_PORTS`）启动本地 CONNECT 代理并回填端口。
   * allowlist 取自 `EgressPolicy` 同一 env 源（一个策略源，不出现第二份白名单）。
   * @returns 代理端口（未启用 0；启动失败抛错——fail-closed，不静默降档）。
   */
  private static async egressProxyPortOf(config: ResolvedConfig): Promise<number> {
    const configured = config.ssrfPolicy?.networkEgress;
    if (configured?.mode === 'proxy') {
      new NetworkEgressGuard(configured);
      return configured.proxyPort!;
    }
    if (configured?.mode !== 'blocked' && KernelEnv.raw(ENV.egressProxy) !== '1') {
      return 0;
    }
    const env = KernelEnv.current();
    const hosts = EgressPolicy.list(env[ENV.egressAllowHosts]);
    const ports = EgressPolicy.list(env[ENV.egressAllowPorts])
      .map(Number)
      .filter((port) => Number.isInteger(port) && port > 0 && port <= 65535);
    const pending = { writes: Promise.resolve() };
    const { proxy } = await EgressProxyLauncher.launch({
      ...configured,
      allowedHosts: configured?.mode === 'blocked' ? [] : configured?.allowedHosts ?? hosts,
      ...(configured?.allowedPorts === undefined && ports.length > 0 ? { allowedPorts: ports } : {}),
      onEgress: (record) => {
        const id = crypto.randomUUID();
        const event = { id, type: 'effect' as const, sessionId: `egress-${id}`, timestamp: new Date().toISOString(), payload: { kind: 'egress', ...record } };
        pending.writes = pending.writes.then(() => config.storage.save(event.sessionId, [event]));
        void pending.writes.catch(() => log.warn('egress.audit.persist_failed', { sessionId: event.sessionId }));
        config.events.emit(event);
        configured?.onEgress?.(record);
      },
    });
    Runtime.egressProxies.set(config, { proxy, flush: () => pending.writes });
    if (configured !== undefined) configured.proxyToken = proxy.token;
    return proxy.port;
  }

  /**
   * guard 档：本进程安装的 fetch 包装（close 链还原；同一进程只允许一个）。
   *
   * 为什么必须安装（2026-12-11 CR）：此前 `mode='guard'` 只构造守卫做校验就返回，
   * `wrapFetch` 全仓无调用点 ⇒ 「进程内 fetch 受白名单/私网约束」是一句空承诺。
   * 现在装配期真正替换 `globalThis.fetch`，dispose 时**仅当当前 fetch 仍是本包装**才还原
   * （不覆盖后来者的补丁）。
   */
  private static readonly fetchGuards = new Map<ResolvedConfig, { readonly restore: () => void }>();

  /**
   * 安装 guard 档 fetch 包装（幂等；同进程第二个 guard 运行时 fail-closed 拒绝）。
   *
   * @param config 已解析配置（读 `ssrfPolicy.networkEgress`）。
   * @returns 无返回值。
   * @throws AttestError 同进程已有另一个 guard 运行时（无法保证还原顺序）。
   */
  private static installFetchGuard(config: ResolvedConfig): void {
    const options = config.ssrfPolicy?.networkEgress;
    if (options?.mode !== 'guard' || Runtime.fetchGuards.has(config)) return;
    if (Runtime.fetchGuards.size > 0) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `同一进程只允许一个 networkEgress=guard 运行时：已有 guard 安装中，` +
          `请先 dispose 旧运行时再创建（嵌套安装无法保证 fetch 还原顺序）`,
      );
    }
    const original = globalThis.fetch;
    const wrapped = new NetworkEgressGuard(options).wrapFetch(original);
    globalThis.fetch = wrapped;
    Runtime.fetchGuards.set(config, {
      restore: (): void => {
        if (globalThis.fetch === wrapped) globalThis.fetch = original;
        Runtime.fetchGuards.delete(config);
      },
    });
  }

  /**
   * 还原 guard 档 fetch 包装（幂等；未启用为 no-op）。
   *
   * @param config 目标运行时配置；缺省还原全部。
   * @returns 无返回值。
   */
  public static stopFetchGuard(config?: ResolvedConfig): void {
    const entries = config === undefined
      ? [...Runtime.fetchGuards.entries()]
      : [...Runtime.fetchGuards.entries()].filter(([key]) => key === config);
    for (const [, entry] of entries) entry.restore();
  }

  /**
   * R2/guard 档统一收尾：先还原 fetch 包装，再停止出口代理（幂等）。
   *
   * @param config 目标运行时配置。
   * @returns 无返回值。
   */
  public static async stopEgress(config: ResolvedConfig): Promise<void> {
    Runtime.stopFetchGuard(config);
    await Runtime.stopEgressProxy(config);
  }

  /** R2：本进程启动的出口代理（proxy 档；close 链统一 stop）。 */
  private static readonly egressProxies = new Map<ResolvedConfig, { readonly proxy: EgressProxy; readonly flush: () => Promise<void> }>();

  /** R2：本进程代理的幂等收尾（close 链调用；未启用为 no-op）。 */
  public static async stopEgressProxy(config?: ResolvedConfig): Promise<void> {
    const proxies = config === undefined ? [...Runtime.egressProxies.entries()] : [...Runtime.egressProxies.entries()].filter(([key]) => key === config);
    for (const [key, entry] of proxies) { await entry.proxy.stop(); Runtime.egressProxies.delete(key); await entry.flush(); }
  }

  /**
   * （GEE Kernel v1 · ADR-0008）Kernel 路径装配：七环编排器 + 复合发现引擎（精英重入 + 实读技能源）。
   *
   * 关键点：
   * - 内层 RLVR 控制器**不传 `onPromote`**——晋升裁决流出后由 Kernel 统一执行
   *   「快照（S3 起）→ 晋升 → 档案退役」的治理尾巴，晋升路径只有一个入口；
   * - 信号源接 `config.runtimeTelemetry`（production 观测行 → 失败挖掘 / 成功密度）；
   * - 固化器复用 `config.crystallizer`（`capabilityCrystallization.enabled` 时构造），
   *   与燧内核共用同一实例——「编辑—固化—观测」面对同一份技能状态。
   *
   * @param config 已解析配置（读 `evolutionRlvr` / `skillRegistry` / `runtimeTelemetry`）
   * @returns Kernel 进化控制器（调用方已保证 skillRegistry 非空）
   */
  private static assembleKernelEvolution(config: ResolvedConfig): EvolutionController {
    const registry = config.skillRegistry;
    const rlvr = config.evolutionRlvr;
    // Kernel 路径用**纯函数**组合器（不自动注册）：候选是待裁决对象，只有走完
    // ring ⑤⑥（快照 → 晋升）才进注册表——现状路径的 `registry.composeByTwist` 会在
    // 门禁之前就把组合产物入册（其既有属性），与「无快照不晋升」的治理语义相抵。
    const compose = (a: Skill, b: Skill, o?: MoireOptions): Skill =>
      MoireComposer.composeByTwist(a, b, o);
    const archive = new BucketedCandidateArchive({
      maxPerBucket: rlvr?.archiveMaxPerBucket,
    });
    const reentry = new EliteReentryDiscovery({
      inner: new TwistDiscoveryEngine({
        skills: () => registry.list(),
        compose,
        maxCandidates: rlvr?.maxCandidates ?? 12,
      }),
    });
    const bundle = RlvrController.createRlvrEvolutionController({
      skills: registry.list(),
      compose,
      model: config.model,
      maxCandidates: rlvr?.maxCandidates,
      samplesPerPrompt: rlvr?.samplesPerPrompt,
      minReward: rlvr?.minReward,
      verifyCommand: rlvr?.verifyCommand,
      verifyCodeFileExtension: rlvr?.verifyCodeFileExtension,
      minGain: rlvr?.minGain,
      autoRun: rlvr?.autoRun === true,
      discovery: reentry,
      // S4 级联评估：静态预检先于 verifyCommand（成本优化只在 Kernel 路径开；
      // kernel:off 路径保持逐行为等价——见 RlvrEvolutionOptions.cascade 的「缺省关」口径）。
      cascade: true,
      // S5 覆盖率分桶：覆盖率闸取最差工况桶（同上，只在 Kernel 路径开）。
      bucketedCoverage: true,
    });
    // 晋升台账（ring ⑤）：落盘 `<workspace>/<ledgerDir>/ledger.jsonl`（默认 `.attestkern/evolution`）。
    // 载入即全链验签：断链/不可用的台账视同缺失（kernel 对缺台账 fail-closed：无快照不晋升）。
    const ledgerDir = join(config.workspaceRoot, rlvr?.ledgerDir ?? '.attestkern/evolution');
    let ledger: PromotionLedgerPort | undefined;
    try {
      const candidate = new HashChainPromotionLedger({ dir: ledgerDir });
      ledger = candidate.verify().ok ? candidate : undefined;
    } catch (err) {
      log.warn('evolution.kernel.ledger.unusable', { dir: ledgerDir, error: String(err) });
    }
    if (ledger === undefined) {
      log.warn('evolution.kernel.ledger.unusable', {
        dir: ledgerDir,
        invariant: `断链/不可用台账视同缺失：无快照不晋升（fail-closed）`,
      });
    }
    return new EvolutionKernel({
      inner: bundle.controller,
      signals: new EvolutionSignalCollector({ telemetry: config.runtimeTelemetry }),
      archive,
      reentry,
      ledger,
      skillsProvider: () => registry.list(),
      applyRestore: (plan) => Runtime.applySkillRestore(registry, plan),
      onPromote: (candidate) => {
        // 用 `replace` 而非 `register`：候选在组合阶段可能已入册，重复注册会抛运行时异常（口径同现状路径）。
        registry.replace(candidate.skill);
        log.info('evolution.promoted', {
          skill: candidate.skill.name,
          source: candidate.source,
        });
      },
    });
  }

  /**
   * （GEE Kernel v1）执行还原计划：技能表恢复为快照态——快照内的技能逐个 replace，
   * 当前表中快照之外的新增者 remove（`SkillRestorePlan` 的 apply 语义，见端口契约）。
   * @param registry 受种技能注册表（组合根持有具体实现）
   * @param plan 台账产出的还原计划
   * @returns 无返回值（void）
   */
  private static applySkillRestore(registry: SkillRegistryPort, plan: SkillRestorePlan): void {
    const currentNames = registry.list().map((s) => s.name);
    const targetNames = new Set(plan.skills.map((s) => s.name));
    for (const skill of plan.skills) {
      registry.replace(skill);
    }
    for (const name of currentNames) {
      if (!targetNames.has(name)) {
        registry.remove(name);
      }
    }
  }
}

// 保持既有公共 API：`ServiceKeys` 定义已下沉到 `./serviceKeys.js`（为打断组合根↔子代理的真值环），
// 此处再导出，使 `src/index.ts` 等既有调用点零改动。
export { ServiceKeys };
export type { AttestRuntime };
