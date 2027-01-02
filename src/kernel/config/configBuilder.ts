import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import { ROUTER_STRATEGIES } from '../../contracts/ports/model/routerStrategy.ts';
import {
  ModelTransportStack,
  MOCK_ADAPTER_ID,
  createModelAdapterRegistry,
  type ModelAdapterIdentity,
  type ModelAdapterRegistry,
  ModelRouter,
  type ModelRouterOptions,
  type RouterStrategy,
} from '../adapters/model/install/routing.ts';
import type { ModelAccessConfig } from './slices/modelAccessConfig.ts';
import { ModelAccessProjection } from './slices/modelAccessProjection.ts';
import type { ModelCapabilityRow } from '../../contracts/ports/model/capability/modelCapabilityRow.ts';
import { BudgetedModel, RouterEntryPricing } from '../adapters/model/install/pricing.ts';
import { CostBudget } from '../adapters/model/api/budget.ts';
import { ConfigError } from './configError.ts';
import { modelRouterEntrySchema } from './configError/modelRouterValidation.ts';
import { providerPresets } from './providerPresets.ts';
import { KernelEnv } from './kernelEnv.ts';
import type { UnconfiguredModelInfo } from '../../contracts/ports/config/unconfiguredModelInfo.ts';
import type { ProviderPresetConfig } from '../../contracts/ports/config/providerPresetConfig.ts';
import { DefaultPromptFragments } from './defaultPromptFragments.ts';
import type { ModelRouterConfig } from './configFile.ts';
import { endpointDefaults } from '../util/api/endpoints.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { join } from 'node:path';
import type { SpillPort } from '../../contracts/ports/memory/spill/spillPort.ts';
import { DenyApproval, CachedApproval, BUILTIN_APPROVAL_RULES, RuleApproval } from '../security/install/approval.ts';
import type { TurnDiffTrackerPort } from '../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import { TurnDiffHooks } from '../adapters/tool/install/turn.ts';
import { ToolHookRunner } from '../core/install/turn.ts';
import { ConfigPolicyDefaults } from '../core/api/policy.ts';
import { FileSpill, MemorySpill } from '../adapters/storage/install/session.ts';
import { DEFAULT_GOAL_MAX_ITERATIONS } from '../autonomy/install/goal.ts';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import { Ed25519AgentIdentity } from '../security/api/delegation.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder/userResponder.ts';
import { ConsoleUserResponder, DefaultUserResponder } from '../adapters/user/install/responders.ts';
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import { RbacPolicy } from '../security/install/policies.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import { ConfigSnapshotComposer } from '../composition/configSnapshotComposer.ts';

/** Spill 默认目录（#74：超大工具输出外溢，避免撑爆上下文）。 */
const DEFAULT_SPILL_DIR = '.attestkern/spill';

/**
 * 端口装配器（组合根一侧）：把 `AttestConfig` parts 收敛为具体端口实例。
 * 原模块级 builder 纯函数归拢为 `ConfigBuilder` 方法族；OOP 收口（2026-09-11）改为实例方法。
 * 2026-11-07 审计 P2：删除「静态门面 → 模块单例」的别名 shim，对外只保留实例入口
 * （默认实例 {@link configBuilder}，也可自行 `new`）。
 */
export class ConfigBuilder {
  /**
   * 模型适配器表（阶段3步骤3.3-a）：构造注入，不再从模块级全局实例取。
   * 缺省新建一张默认表（无可变共享状态；组合根可注入含测试 codec 的表）。
   */
  private readonly adapters: ModelAdapterRegistry;

  /**
   * @param adapters 模型适配器注册表；缺省为默认表。
   */
  public constructor(
    adapters: ModelAdapterRegistry = createModelAdapterRegistry(),
    private readonly modelAccess?: ModelAccessConfig,
  ) {
    this.adapters = adapters;
  }

  /**
   * 装配审批端口（#M4）：未开启缓存时原样返回；开启则包一层 `CachedApproval`。
   * 策略指纹取「审批后端名 | 沙箱后端名」——任一侧策略变化即整体失效，
   * 避免沿用旧裁决（例如把 sandbox 从 policy 换成 restricted 后仍按旧结论放行）。
   *
   * **缺省拒绝（fail-closed，2026-11-03 盘点 BLOCKER 修复）**：未注入 `approvals` 时落到
   * `DenyApproval`（全拒绝），不再落到 `AutoApproval`（全放行）——审批端口从未被拒绝过的
   * 执行记录没有审计价值。需要自动放行必须显式注入 `AutoApproval`。
   * BREAKING（0.1.0-alpha.5）：依赖缺省放行的调用方必须改为显式注入。
   *
   * **权限规则接线（A2，2026-12-11）**：`permission` 段（`attestkern.json`）此前只被校验、
   * 没有任何消费者。现在本方法把三态收敛为单一裁决点（详见 {@link approvalPortOf}）：
   * 只给 `permission` ⇒ `RuleApproval`（内置规则 + 用户规则，缺省 deny）；同时给 `approvals`
   * 端口与 `permission` ⇒ CONFIG_ERROR；都给不出 ⇒ 现状 `DenyApproval`。
   * @param partial 用户配置（approvals / approvalCache / permission）
   * @param sandbox 沙箱端口（policy 档位裁决依赖）
   * @returns 审批端口（可含缓存包装层）
   */
  public buildApprovals(partial: AttestConfig, sandbox: SandboxPort): ApprovalPort {
    const inner = this.approvalPortOf(partial);
    if (partial.approvalCache !== true) {
      return inner;
    }
    return new CachedApproval(inner, {
      cwd: partial.workspaceRoot,
      policyFingerprint: `${inner.name}|${sandbox.name}`,
      maxEntries: partial.approvalCacheMaxEntries,
    });
  }

  /**
   * 选择审批策略内核（`buildApprovals` 的决策段，与缓存包装分离）。
   *
   * 三态（互斥且穷尽）：
   *  1. 无 `permission` ⇒ `approvals` 端口原样，缺省 `DenyApproval`（现状零行为变更）；
   *  2. 有 `permission`、无 `approvals` ⇒ `RuleApproval`，规则 = 内置基线 + 用户规则
   *     （聚合语义 deny 优先），未命中按 `permission.defaultDecision`（缺省 deny）；
   *  3. 两者同时存在 ⇒ **抛 CONFIG_ERROR**：两种来源都会独立给出 allow/deny，
   *     静默选一边等于让另一边「配了但没生效」——本仓反复出现的同型缺陷。
   *
   * @param partial 用户配置（approvals / permission）。
   * @returns 审批端口内核（不含缓存装饰）。
   * @throws ConfigError 同时注入 `approvals` 与 `permission` 时（附两种修法）。
   */
  private approvalPortOf(partial: AttestConfig): ApprovalPort {
    const permission = partial.permission;
    if (permission === undefined) {
      return partial.approvals ?? new DenyApproval();
    }
    if (partial.approvals !== undefined) {
      throw new ConfigError(
        `approvals 与 permission 同时存在：审批策略必须二选一，拒绝静默覆盖（` +
          `否则有一侧「配了但从不生效」）。两种修法：` +
          `① 删除 permission 段，把规则直接并入 approvals 端口所代表的策略；` +
          `② 删除编程注入的 approvals，让 permission.rules 与内置 BUILTIN_APPROVAL_RULES 合并后交给 RuleApproval`,
      );
    }
    return new RuleApproval({
      // 内置基线（默认档 rm/del 拦截的单一真源）+ 用户参数级规则；聚合语义 deny 优先。
      rules: [...BUILTIN_APPROVAL_RULES, ...(permission.rules ?? [])],
      // 缺省 deny：放行未命中请求等于把白名单审批变成黑名单审批（安全方向相反）。
      defaultDecision: permission.defaultDecision ?? 'deny',
    });
  }

  /** 装配工具钩子（#M5）：目前只有变更追踪钩子，后续钩子在此追加注册即可。 */
  public buildHooks(tracker: TurnDiffTrackerPort, workspaceRoot: string, overrides?: {
    readonly names: readonly string[] | 'all'; readonly begin: SandboxPort['observeExtensionWrites'];
  }): ToolHookRunner {
    const runner = new ToolHookRunner();
    runner.add(new TurnDiffHooks(tracker, workspaceRoot, overrides).hooks());
    return runner;
  }

  /**
   * 装配模型端口（#M6 + #S29 + F3）：
   * - 每个实际模型调用独立预占并结算。多模型在各路由条目内按实际单价记账。
   * - 重试合并各次用量，最外层熔断只统计一次逻辑调用。
   */
  public buildModel(partial: AttestConfig, budget: CostBudget | undefined): ModelPort {
    const inner =
      partial.modelRouter !== undefined
        // modelRouter 存在时**覆盖**显式 model——可行动告警在 attestKernelAssembler（那里才知道
        // model 是显式传入还是装配器缺省填充；review-r20 P3：本层无法区分，warn 会误响）。
        ? this.buildRouter(partial.modelRouter, partial.unconfiguredModel, partial.providerPresets, budget)
        : partial.model;
    // 每次实际调用按路由条目独立预占和计费，外层只负责重试和熔断。
    return this.decorateModel(inner, partial, partial.modelRouter ? undefined : budget);
  }

  /** 显式备用端口也走候选过滤和同一账本。只暴露端口实际提供的流式能力。 */
  public buildFallback(port: AttestConfig['fallbackModel'], budget: CostBudget | undefined): AttestConfig['fallbackModel'] {
    if (!port) return undefined;
    const validated = modelRouterEntrySchema.safeParse({
      model: port.name,
      ...(port.capabilities === undefined ? {} : { capabilities: port.capabilities }),
      ...(port.maxContextTokens === undefined ? {} : { maxContextTokens: port.maxContextTokens }),
    });
    if (!validated.success) throw new ConfigError('fallbackModel 名称、能力或上下文上限非法');
    const { model, capabilities, maxContextTokens } = validated.data;
    const adapter = budget && budget.limitUsd > 0 ? new BudgetedModel(port, budget) : port;
    const router = new ModelRouter({
      strategy: 'round-robin', entries: [{ model, capabilities, maxContextTokens, adapter }],
    });
    return {
      name: model, capabilities, maxContextTokens, generate: router.generate.bind(router),
      ...(port.stream ? { stream: router.stream.bind(router) } : {}),
    };
  }

  /**
   * 给模型端口套上重试 / 熔断 / 预算装饰链（主模型与独立审查模型共用同一口径）。
   *
   * 单模型执行顺序为 Circuit(Retrying(Budgeted(inner)))。重试前先结算已发生的费用。
   * @param inner 底层模型端口。
   * @param partial 配置（重试/熔断开关与参数）。
   * @param budget 成本预算（可选）。
   * @returns 装饰后的模型端口。
   */
  public decorateModel(
    inner: ModelPort,
    partial: AttestConfig,
    budget: CostBudget | undefined,
  ): ModelPort {
    const access = this.modelAccess ?? ModelAccessProjection.of(partial);
    const metered = budget !== undefined && budget.limitUsd > 0 ? new BudgetedModel(inner, budget) : inner;
    return ModelTransportStack.wrap(
      metered,
      access.retryEnabled ? access : undefined,
      access.circuitEnabled ? access : undefined,
    );
  }

  /**
   * 装配模型路由（#B4）：按 modelRouter 配置把多个底层适配器包成单一 ModelRouter。
   * 条目可只写「模型名 + 适配器」，也可声明 `provider` / `baseUrl` / `apiKey`（端点与凭据随条目走，
   * 缺凭据时由宿主提供占位工厂，否则拒绝装配。
   *
   * 2026-12-12 CR4：`providerPresets` 覆盖必须沿本条路径下传（此前只被
   * `ModelShortcutResolver` 消费）——否则用户写的自建网关覆盖被静默忽略，条目仍取内建公网端点。
   * @param cfg 路由配置。
   * @param unconfigured 缺凭据时的占位工厂。
   * @param providerPresetOverrides `attestkern.json` 的 `providerPresets`（同 id 整条替换/新 id 追加）。
   * @returns 模型端口。
   */
  public buildRouter(
    cfg: ModelRouterConfig,
    unconfigured?: (info: UnconfiguredModelInfo) => ModelPort,
    providerPresetOverrides?: readonly ProviderPresetConfig[],
    budget?: CostBudget,
  ): ModelPort {
    // M118 单源收敛：运行时清单唯一来自 contracts ROUTER_STRATEGIES（与 RouterStrategy 类型
    // 联合逐值一致，tests/unit/configSelfHeal.test.ts 双向机械核对）——此前这里内联手写
    // 第二份 Set（审计 P2-2「同类逻辑第二份」信号）。
    const VALID_STRATEGIES: ReadonlySet<string> = new Set<string>(ROUTER_STRATEGIES);
    if (!VALID_STRATEGIES.has(cfg.strategy)) {
      throw new ConfigError(
        `modelRouter.strategy 取值 "${String(cfg.strategy)}" 非法，允许: ${String([...VALID_STRATEGIES].join(' | '))}`,
      );
    }
    if (cfg.entries.length === 0) {
      throw new ConfigError(`modelRouter.entries 不能为空（fail-closed）`);
    }
    const entries: ModelRouterOptions['entries'] = cfg.entries.map((entry) => {
      const adapter = this.buildRouterAdapter(entry, unconfigured, providerPresetOverrides);
      return {
        adapter: budget ? new BudgetedModel(adapter, budget, undefined, entry.model) : adapter,
        model: entry.model, maxContextTokens: entry.maxContextTokens, capabilities: entry.capabilities,
        ...(entry.pricing === undefined ? {} : { pricing: RouterEntryPricing.normalize(entry.pricing) }),
      };
    });
    return new ModelRouter({
      entries,
      strategy: cfg.strategy as RouterStrategy,
      taskField: cfg.taskField,
      ...(cfg.roles !== undefined ? { roles: cfg.roles } : {}),
    });
  }

  /**
   * 按 adapter 类型名构造底层模型适配器（**走一张表**：`adapters/model/modelAdapterRegistry.ts`）。
   *
   * 端点与凭据的解析优先级（2026-11-27 根因修复：此前只认适配器环境变量）：
   * 1. 端点：条目 `baseUrl` > 厂商预设（`provider`）的 `baseUrl` > `defaults/endpoints.json` 兜底；
   * 2. 凭据：条目 `apiKey` > `apiKeyEnv`（条目指定，缺省用适配器声明的变量名）环境变量；
   * 3. 是否需要凭据：厂商预设的 `needsKey` > 适配器兜底的 `requiresApiKey`。
   *
   * 缺凭据时：宿主给了占位工厂 → 返回占位端口（fail-soft）；否则抛可行动 `ConfigError`。
   * @param entry modelRouter 的条目（模型名 + 可选适配器/厂商/端点/凭据）。
   * @param unconfigured 缺凭据时的宿主占位工厂（可选；不给则 fail-closed）。
   * @param providerPresetOverrides `providerPresets` 覆盖（与 `attestkern.json` 同形）。
   * @returns 对应的模型端口。
   * @throws ConfigError 适配器类型未知、厂商预设不存在，或（未提供占位工厂时）必需凭据缺失。
   */
  public buildRouterAdapter(
    entry: ModelRouterConfig['entries'][number],
    unconfigured?: (info: UnconfiguredModelInfo) => ModelPort,
    providerPresetOverrides?: readonly ProviderPresetConfig[],
  ): ModelPort {
    const preset = this.providerPresetOf(entry, providerPresetOverrides);
    const type = ConfigBuilder.adapterTypeOf(entry, preset);
    const spec = this.adapters.get(type);
    if (spec === undefined) {
      throw new ConfigError(`modelRouter 未知 adapter 类型 "${String(type)}"`);
    }
    const identity = ConfigBuilder.identityOf(entry);
    if (spec.defaultsId === undefined) {
      return this.adapters.create(type, { baseUrl: '', model: entry.model }, identity); // mock：无端点、无凭据
    }
    const defaults = endpointDefaults.resolveAdapter(spec.defaultsId);
    if (defaults === undefined) {
      throw new ConfigError(`modelRouter 的 adapter "${String(type)}" 未登记于 defaults/endpoints.json`);
    }
    const baseUrl = entry.baseUrl ?? preset?.baseUrl ?? defaults.baseUrl;
    const apiKeyEnv = entry.apiKeyEnv ?? defaults.apiKeyEnv;
    const apiKey = entry.apiKey ?? this.readCredential(apiKeyEnv);
    const requiresApiKey = preset?.needsKey ?? defaults.requiresApiKey;
    if (requiresApiKey && (apiKey === undefined || apiKey === '')) {
      if (unconfigured !== undefined) {
        return unconfigured({ adapter: type, model: entry.model, apiKeyEnv });
      }
      throw new ConfigError(this.missingCredentialMessage(entry, type, apiKeyEnv));
    }
    return this.adapters.create(type, {
      baseUrl,
      model: entry.model,
      ...(apiKey === undefined ? {} : { apiKey }),
    }, identity);
  }

  /**
   * 已配置模型的能力矩阵行（EX-01）：路由条目逐条一行，快捷串一行。
   * 只读矩阵与部署方声明，不构造端口、不触发探测。
   * @param router 文件里的 `modelRouter`（缺省表示没有路由）。
   * @param shortcut 字符串快捷解析出的适配器 / 提供商 / 模型（没有快捷串时为 undefined）。
   * @param providerPresetOverrides `providerPresets` 覆盖。
   * @returns 矩阵行；宿主直接注入 ModelPort 时为空数组（没有可识别的模型版本）。
   */
  public modelCapabilities(
    router: ModelRouterConfig | undefined,
    shortcut: { readonly adapter: string; readonly provider: string; readonly model: string } | undefined,
    providerPresetOverrides?: readonly ProviderPresetConfig[],
  ): readonly ModelCapabilityRow[] {
    if (router !== undefined) {
      return Object.freeze(router.entries.map((entry) => this.adapters.capabilityRow(
        ConfigBuilder.adapterTypeOf(entry, this.providerPresetOf(entry, providerPresetOverrides)),
        entry.model,
        ConfigBuilder.identityOf(entry),
      )));
    }
    if (shortcut !== undefined) {
      return Object.freeze([this.adapters.capabilityRow(shortcut.adapter, shortcut.model, { provider: shortcut.provider })]);
    }
    return Object.freeze([]);
  }

  /** 条目生效的适配器类型：条目 `adapter` > 厂商预设 `adapter` > mock。 */
  private static adapterTypeOf(
    entry: ModelRouterConfig['entries'][number],
    preset: ProviderPresetConfig | undefined,
  ): string {
    return entry.adapter ?? preset?.adapter ?? MOCK_ADAPTER_ID;
  }

  /** 条目进入能力矩阵的身份：提供商 + 部署方声明（只带存在的字段）。 */
  private static identityOf(entry: ModelRouterConfig['entries'][number]): ModelAdapterIdentity {
    return {
      ...(entry.provider === undefined ? {} : { provider: entry.provider }),
      ...(entry.capabilities === undefined ? {} : { capabilities: entry.capabilities }),
      ...(entry.maxContextTokens === undefined ? {} : { maxContextTokens: entry.maxContextTokens }),
    };
  }

  /**
   * 取条目声明的厂商预设。
   * @param entry 路由条目。
   * @param overrides `providerPresets` 覆盖（同 id 整条替换；新 id 追加）。
   * @returns 预设；条目未声明 `provider` 时为 undefined。
   * @throws ConfigError 声明了 `provider` 但目录里没有该厂商（拼错必须当场可见）。
   */
  private providerPresetOf(
    entry: ModelRouterConfig['entries'][number],
    overrides?: readonly ProviderPresetConfig[],
  ): ProviderPresetConfig | undefined {
    if (entry.provider === undefined) {
      return undefined;
    }
    const preset = providerPresets.byId(entry.provider, overrides);
    if (preset === undefined) {
      throw new ConfigError(
        `modelRouter 条目 "${entry.model}" 的 provider "${entry.provider}" 未在厂商预设目录中登记` +
          `（检查 defaults/providers.json，或用配置 providerPresets 覆盖）`,
      );
    }
    return preset;
  }

  /**
   * 读取一个凭据环境变量（空白视为未设置，与 endpointDefaults 同口径）。
   * @param name 变量名（undefined ⇒ 未声明）。
   * @returns 去空白后的值；未设置/空白为 undefined。
   */
  private readCredential(name: string | undefined): string | undefined {
    if (name === undefined) {
      return undefined;
    }
    const raw = (KernelEnv.current()[name] ?? '').trim();
    return raw === '' ? undefined : raw;
  }

  /**
   * 缺凭据的可行动错误：同时给出「配到条目上」与「配到环境/服务端」两条出路。
   * 此前只说「需要环境变量 OPENAI_API_KEY」，而用户明明用 providerKeys 配了 deepseek——
   * 报错指向了错误的方向（2026-11-27 真机故障）。
   * @param entry 路由条目。
   * @param adapter 生效适配器标识。
   * @param apiKeyEnv 生效的凭据环境变量名。
   * @returns 错误文案。
   */
  private missingCredentialMessage(
    entry: ModelRouterConfig['entries'][number],
    adapter: string,
    apiKeyEnv: string | undefined,
  ): string {
    return (
      `modelRouter 条目 "${entry.model}"（adapter ${adapter}）缺少凭据：` +
      `请给条目写 "apiKey" 或 "provider"（指向已配置 providerKeys 的厂商），` +
      `或写 "baseUrl" + "apiKey"${apiKeyEnv === undefined ? '' : `，或设置环境变量 ${apiKeyEnv}`}；` +
      `常驻服务可开启「未配置占位模型」先启动、再到设置页补配置。`
    );
  }

  /**
   * 装配 Agent 密码学身份端口（#S33）：仅当配置了 `agentIdentity`（私钥或 runtimeId）时构造 `Ed25519AgentIdentity`。
   * 无第三方依赖（仅 Node 内置 node:crypto）。不配则端口为 undefined，`agent_identity` 工具不注册。
   */
  public buildIdentity(partial: AttestConfig): AgentIdentityPort | undefined {
    if (partial.agentIdentity === undefined) {
      return undefined;
    }
    return new Ed25519AgentIdentity({
      privateKeyPkcs8Base64: partial.agentIdentity.privateKeyPkcs8Base64,
      agentRuntimeId: partial.agentIdentity.agentRuntimeId,
    });
  }

  /** 自动选择用户回答器：TTY 交互用 Console，否则 fail-soft 的 Default。 */
  public autoUserResponder(): UserResponder {
    return process.stdout.isTTY ? new ConsoleUserResponder() : new DefaultUserResponder();
  }

  /** 同一次启动只生成一个身份。委派显式签发端口优先，否则沿用这个身份。 */
  public assembleAgents(
    partial: AttestConfig,
    ports: Pick<SubagentPortSeed,
      'approvals' | 'sandbox' | 'events' | 'spill' | 'spiller' | 'escalation' | 'elevatedSandbox' |
      'longTermMemory' | 'plan' | 'planMode' | 'todo' | 'userResponder' | 'authZenPolicy'
    >,
    costBudget: CostBudget | undefined,
  ) {
    const identity = this.buildIdentity(partial);
    const shared = this.sharedSettings(partial, identity);
    const { approvals, sandbox, events, spill, spiller, escalation, elevatedSandbox,
      longTermMemory, plan, planMode, todo, userResponder, authZenPolicy } = ports;
    const rbacRole = partial.rbac?.enabled === true ? partial.rbac.role : undefined;
    const rolePolicy =
      partial.rbac?.enabled === true
        ? new RbacPolicy({
            toolCatalog: () => Object.values(TOOL_NAMES),
            ...(partial.rbac.roles !== undefined ? { roles: partial.rbac.roles } : {}),
          })
        : undefined;
    const seed: SubagentPortSeed = {
      ...shared,
      // 子代独立持有重试和熔断状态，与父级共用解析策略和预算。
      model: this.buildModel(partial, costBudget),
      ...(costBudget && { parentBudget: () => costBudget.snapshot() }),
      events,
      sandbox,
      approvals,
      spill,
      spiller,
      escalation,
      elevatedSandbox,
      longTermMemory,
      ...(rolePolicy !== undefined ? { rolePolicy, role: rbacRole } : {}),
      ...(authZenPolicy !== undefined ? { authZenPolicy } : {}),
      // todo / responder 透传（2026-11-01 接线收口）：子代「待办未完成」纠偏必须读
      // `todo_write` 写入的同一端口；responder 透传防子代重建工具集时提问退化为占位答案。
      todo,
      userResponder,
      // 父子树（alpha.21）：宿主注入则编排器写入同一实例，编队面可查运行中子会话。
      tree: partial.subagentTree,
      // 计划门禁透传（2026-10-01 审计）：子代工具集在装配期就拿不到父级计划状态的话，
      // `--plan` 只读语义会在 subagent / run_workflow / run_goal 三条委派路径上被绕过。
      plan,
      planMode,
      // 子代系统提示（2026-10-06 第六十一轮真实模型跑测）：只给**运行环境段**。
      // 子代原先 fragments 缺省 ⇒ `systemPrompt` 实测 0 token，于是按 POSIX 假设在 cmd.exe 上试错，
      // 并把「不是内部或外部命令」误判成「隔离 shell 不可用」回传主代理（主代理照抄进最终答复）。
      // 只给环境段而不是整段编码 SOP：子代工具集是裁剪过的，整段 SOP 会指向它没有的工具。
      fragments: DefaultPromptFragments.environmentFragment(),
      // R2 proxy 档：env 开关下组合根回填的代理端口（子代 shell 与父同源，行为不漂移）。
      // 未显式声明该字段的 ResolvedConfig 形态按 0 处理（guard 档）。
      egressProxyPort: () => ({ port: partial.ssrfPolicy?.networkEgress?.proxyPort ?? 0, token: partial.ssrfPolicy?.networkEgress?.proxyToken ?? '' }),
      subagent: {
        maxDepth: partial.subagentMaxDepth,
        maxConcurrency: partial.subagentConcurrency,
        maxSteps: partial.subagentMaxSteps,
      },
    };
    return { identity, shared, seed };
  }

  private sharedSettings(partial: AttestConfig, identity: AgentIdentityPort | undefined) {
    return {
      workspaceRoot: partial.workspaceRoot,
      storage: partial.storage,
      maxSteps: partial.maxSteps ?? ConfigPolicyDefaults.maxSteps,
      goalMaxIterations: partial.goalMaxIterations ?? DEFAULT_GOAL_MAX_ITERATIONS,
      ...ConfigSnapshotComposer.inherited(partial, 'parent'),
      delegationSigner: partial.delegationSigner ?? identity,
    };
  }

  /** 构建外溢端口：自定义优先，否则按 spillAdapter 选内置实现。 */
  public buildSpill(partial: AttestConfig): SpillPort {
    if (partial.spill !== undefined) {
      return partial.spill;
    }
    if (partial.spillAdapter === 'memory') {
      return new MemorySpill();
    }
    return new FileSpill(join(partial.workspaceRoot, partial.spillDir ?? DEFAULT_SPILL_DIR), {
      maxFiles: partial.spillMaxFiles,
    });
  }
}

// 2026-11-07 审计 P2：删除「静态门面 → 模块单例」的别名 shim（同一能力两套入口）。
/** 默认装配器实例（无状态；组合根可直接复用或自行 new）。 */
export const configBuilder = new ConfigBuilder();
