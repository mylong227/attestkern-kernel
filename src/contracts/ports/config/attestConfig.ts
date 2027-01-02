import type { ModelPort, RoutePrice } from '../model/model.ts';
import type { RouterEntry } from '../model/routerEntry.ts';
import type { StoragePort } from '../memory/storage/storagePort.ts';
import type { ApprovalPort } from '../runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../runtime/sandbox/sandboxPort.ts';
import type { EventPort } from '../runtime/eventPort.ts';
import type { ToolPort } from '../tool/tool/toolPort.ts';
import type { ExtraTool } from '../tool/extraTool.ts';
import type { SpillPort } from '../memory/spill/spillPort.ts';
import type { WorkerRegistryPort } from '../worker/workerRegistryPort.ts';
import type { MediaAnalysisConfig } from '../media/mediaAnalysisConfig.ts';
import type { PluginConfig } from './pluginConfig.ts';
import type { UserResponder } from '../runtime/userResponder/userResponder.ts';
import type { TodoPort } from '../runtime/todo/todoPort.ts';
import type { PlanPort } from '../runtime/plan/planPort.ts';
import type { RetrievalPort } from '../retrieval/retrievalPort.ts';
import type { EscalationPort } from '../runtime/escalation/escalationPort.ts';
import type { AgentIdentityConfig } from '../runtime/agentIdentity/agentIdentityConfig.ts';
import type { LongTermMemoryPort } from '../memory/longTermMemory/longTermMemoryPort.ts';
import type { ToolInputSink } from '../tool/toolInputSink.ts';
import type { EvolutionController } from '../runtime/evolution.ts';
import type { SelfVerifyConfig } from './selfVerifyConfig.ts';
import type { DecisionEngineConfig } from './decisionEngineConfig.ts';
import type { DecisionEngine } from '../decision/decisionEngine/decisionEngine.ts';
import type { EnforcementMode } from '../security/enforcementMode.ts';
import type { ContentTrustTier } from '../security/trustTier.ts';
import type { CtaMode } from '../security/contextTaint/ctaMode.ts';
import type { StepUpPort } from '../security/contextTaint/stepUpPort.ts';
import type { McpTaskPort } from '../mcp/mcpTaskPort.ts';
import type { McpCtaPort } from '../mcp/mcpCtaPort.ts';
import type { DelegationToken } from '../runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../runtime/delegation/delegationTrustStore.ts';
import type { DelegationRevocationPort } from '../runtime/delegation/delegationRevocationPort.ts';
import type { DelegationUsage } from '../runtime/delegation/delegationUsage.ts';
import type { AgentIdentityPort } from '../runtime/agentIdentity/agentIdentityPort.ts';
import type { ReasoningEffort } from '../model/reasoningEffort.ts';
import type { EvolutionRlvrConfig } from './evolutionRlvrConfig.ts';
import type { CapabilityConfig } from './capabilityConfig.ts';
import type { SsrfPolicyConfig } from '../security/ssrfPolicyConfig.ts';
import type { RbacConfig } from './rbacConfig.ts';
import type { RuntimeTelemetryPort } from '../runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { McpServerConfig } from '../mcp/mcpServerConfig.ts';
import type { Skill } from '../skill/skill.ts';
import type { LspServerConfig } from '../tool/lsp/lspServerConfig.ts';
import type { ModelRouterConfig } from './modelRouterConfig.ts';
import type { ProviderPresetConfig } from './providerPresetConfig.ts';
import type { UnconfiguredModelInfo } from './unconfiguredModelInfo.ts';
import type { PermissionConfig } from './permissionConfig.ts';

export type { UnconfiguredModelInfo } from './unconfiguredModelInfo.ts';
import type { RuntimeLimitsConfig } from './runtimeLimits/runtimeLimitsConfig.ts';
import type { AuthZenPolicyConfig } from '../security/authzen/authZenPolicyConfig.ts';
import type { InterjectionConfig } from './interjectionConfig.ts';
import type { CalibratedAutonomyConfig } from './calibratedAutonomyConfig.ts';
import type { RetrievalContextConfig } from './retrievalContextConfig.ts';
import type { SemanticRecallConfig } from './semanticRecallConfig.ts';
import type { ContextPolicyConfig } from './contextPolicyConfig.ts';
import type { SubagentTreePort } from '../subagent/subagentTreePort.ts';
import type { ToolCacheConfig } from './toolCacheConfig.ts';
import type { CapFlowConfig } from './capflowConfig.ts';

/**
 * （P3）自验证回环配置：写源码后自动跑受限测试并回灌失败摘要。
 *
 * 默认全部保守：超时 120s、输出上限 256 KiB、冷却 60s、每会话最多 3 次、摘要 15 行。
 * `enabled === true` 后取命令的优先级：**显式 `command` 直接生效**（不受「仓库有测试症状」闸门约束）；
 * 未给 `command` 时由 `SelfVerifyCommandDetector` 从仓库证据推断（npm / pytest / cargo / go /
 * maven / gradle / rspec / dotnet / make）；两者皆无则不启用（fail-closed）。
 */
export interface AttestConfig {
  readonly workspaceRoot: string;
  readonly maxSteps: number;
  /** 回合 token 预算（V2.1 / B4，可选）：累计模型 usage 超限即停止步进交由总结收尾。0/缺省关闭。 */
  readonly turnTokenBudget?: number | undefined;
  /**
   * 工具调用看门狗（M19，默认 600000=10 分钟）：单次工具执行超过该墙钟仍未返回即放弃等待，
   * 给模型一条「看门狗超时」失败结果（挂死的工具不再冻结整回合；0 = 关闭）。
   * 只约束 JS 工具端口；内核原生工具与自带超时的 shell/web 不受影响。
   */
  readonly toolCallTimeoutMs?: number | undefined;
  readonly model: ModelPort;
  /** 主模型尚未投递增量即过载时可切换一次。能力、窗口和预算检查沿用路由规则。 */
  readonly fallbackModel?: (ModelPort & Pick<RouterEntry, 'capabilities' | 'maxContextTokens'>) | undefined;
  /**
   * `modelRouter` 某条目缺凭据时的**宿主占位端口工厂**（可选）。
   *
   * 提供即 fail-soft：缺凭据的条目换成该工厂返回的占位模型，装配继续成功（常驻服务因此能
   * 「先起来、再去设置页配 Key」）；不提供保持 fail-closed（抛带下一步动作的 `ConfigError`）。
   * 语义与 `serve` 对主模型的 `UnconfiguredModel` 一致：占位端口只在真正生成时报错，
   * 绝不静默回落到 mock 把「没配」伪装成「模型回答了」。
   */
  readonly unconfiguredModel?: ((info: UnconfiguredModelInfo) => ModelPort) | undefined;
  readonly storage: StoragePort;
  readonly approvals?: ApprovalPort | undefined;
  /**
   * 风险承认口令（S1，2026-12-10 审计；可选）：`AutoApproval` × `passthrough/policy` 沙箱的
   * 组合会在装配期被 `AdapterCombinationGuard` 拒绝（组合后 shell/写文件类工具的实质门禁
   * 同时消失）；确为受控环境的宿主显式传 `'unsafe-adapter-combination'` 承认风险后放行，
   * 并落一条启动期审计日志。取值是固定字符串而非布尔——防止「顺手 true」式逃生门。
   */
  readonly riskAcknowledgement?: 'unsafe-adapter-combination' | undefined;
  /**
   * 推理强度（#B6，可选）：none / minimal / low / medium / high / xhigh / max，透传为模型 reasoning_effort。
   *
   * 7 档与配置文件校验器 `REASONING_EFFORTS`、厂商预设清单一致（原 5 档类型与之不符，见 `configFile.ts` 同名字段）。
   */
  readonly reasoning?: ReasoningEffort | undefined;
  readonly sandbox?: SandboxPort | undefined;
  readonly events?: EventPort | undefined;
  readonly tools?: ToolPort | undefined;
  /**
   * MCP 客户端服务器（可选）：`McpServersBridge.startFromRuntime(runtime)` 读取本字段，经 SDK 连接器
   * （stdio / Streamable HTTP+SSE，含 auth 头）连接并把远端工具注册进工具面。
   * 未配置 = 零连接、零开销。
   */
  readonly mcpServers?: readonly McpServerConfig[] | undefined;
  readonly extraTools?: readonly ExtraTool[] | undefined;
  readonly compactionMaxTokens?: number | undefined;
  readonly compactionKeepRecent?: number | undefined;
  /**
   * 发往模型前的**确定性无损收缩**（P2 打磨，默认 true）。
   * 只裁行尾空白 / 3+ 连续空行 / 整段 JSON 缩进，不删字符级事实；关闭后逐字节回到旧行为。
   */
  readonly compactionDeterministicShrink?: boolean | undefined;
  /**
   * 是否把 token 记账下沉到原生内核（G8，2026-10-03；**默认 false ＝ 走 TS**）。
   *
   * ## 为什么默认关（而不是"有原生就用"）
   *
   * 本机实测（报告 §3.8 发现 1）：同语料 1,108 条 / 775,600 字符，TS 纯计数 **6.12 ms**，
   * 走 native `context.estimate` **27.8–40.7 ms（慢 4.5–6.7×）**。根因是**封送成本占主导**
   * （`JSON.stringify` 单项 12.08 ms / 925 KB，占 native 全往返 29.7%），且 Rust 侧无缓存，
   * 而 TS 侧已有 LRU + 零分配。⇒ "下沉 Rust 即加速"在本路径上是**净亏**。
   *
   * ## 为什么翻转默认是安全的
   *
   * 两条路径**逐位相同**（既有断言：`native` 估算与 JS 结果一致）⇒ 翻转只去掉了额外延迟，
   * 不改变任何记账结果。需要原生路径时显式开启（配置或 `ATTESTKERN_NATIVE_TOKEN_ACCOUNTING=1`）。
   */
  readonly nativeTokenAccounting?: boolean | undefined;
  /** 自定义外溢端口（不传用内置实现）。 */
  readonly spill?: SpillPort | undefined;
  /** 内置外溢后端：file（落盘，跨重启可恢复，默认）| memory（进程内）。 */
  readonly spillAdapter?: 'memory' | 'file' | undefined;
  /** 文件外溢目录（相对 workspaceRoot，默认 .attestkern/spill）。 */
  readonly spillDir?: string | undefined;
  /** 输出超过此字节数触发外溢（默认 16384）。 */
  readonly spillMaxInlineBytes?: number | undefined;
  /** 外溢后保留的预览字节数（默认 2048）。 */
  readonly spillPreviewBytes?: number | undefined;
  /**
   * 文件外溢**产物保留上限**（个，默认 512；`0` = 不回收）。
   *
   * 审计 §1.7「spill 产物无回收」的收口：此前 `.attestkern/spill` 只写不删、无界增长。
   * 超限按 mtime 删最旧（`spill_read` 的现实用法是同回合回读，最旧的先淘汰）。
   */
  readonly spillMaxFiles?: number | undefined;
  readonly workers?: WorkerRegistryPort | undefined;
  /** 子智能体最大派生深度（默认 2：允许 1 层子智能体，depth >= 该值即拒绝）。 */
  readonly subagentMaxDepth?: number | undefined;
  /** 子智能体并发上限（默认 16）。 */
  readonly subagentConcurrency?: number | undefined;
  /** 单个子智能体的步数上限（默认 200）。 */
  readonly subagentMaxSteps?: number | undefined;
  /**
   * 子代理父子树（alpha.21，可选）：宿主注入后，编排器把「父 → 子 / 调用 → 子」
   * 写入同一实例；编队面无需等 `tool_result` 即可读到运行中子会话 id。
   * 缺省 = 编排器内部自建（外部不可见，零行为变更）。
   */
  readonly subagentTree?: SubagentTreePort | undefined;
  readonly fragments?: readonly string[] | undefined;
  /** 启用 FFI 原生后端（#66）：工具执行路由到 Rust 内核 in-process；内核不可用时静默回退 TS。 */
  readonly native?: boolean | undefined;
  /** 计划模式（#77）：开启后未批准计划前，ToolGate 拦截所有写类工具（探索/提问/计划类可用）。 */
  readonly planMode?: boolean | undefined;
  /** 自定义用户回答端口（不传按 TTY 自动选 Console/Default）。 */
  readonly userResponder?: UserResponder | undefined;
  /** 自定义待办端口（不传用内存实现）。 */
  readonly todo?: TodoPort | undefined;
  /** 自定义计划端口（不传用内存实现）。 */
  readonly plan?: PlanPort | undefined;
  /** 延迟加载工具名清单（#M1）：列出的工具默认不注入模型上下文，需经 tool_search 发现后可见（省上下文）。 */
  readonly deferredTools?: readonly string[] | undefined;
  /** 自定义检索端口（#M2，缺省用内存 BM25）。会话历史事件经记录器索引后供 memory_search 检索。 */
  readonly retrieval?: RetrievalPort | undefined;
  /** 升级审批端口（#G3/G4，缺省 DenyEscalation=fail-closed 不提权）。沙箱拒绝时咨询，决定是否提权重试。 */
  readonly escalation?: EscalationPort | undefined;
  /** 提权后的复核沙箱。缺省拒绝提权，显式注入后由该端口复核。 */
  readonly elevatedSandbox?: SandboxPort | undefined;
  /** 审批缓存（#M4，默认关）：开启后同一「工具 + 规范化命令 + cwd + 策略指纹」只问一次。 */
  readonly approvalCache?: boolean | undefined;
  /** 审批缓存上限（#M4，默认 256）：超出按 LRU 淘汰。 */
  readonly approvalCacheMaxEntries?: number | undefined;
  /**
   * 权限规则段（`attestkern.json` 的 `permission`，A2）：与 `FileConfig.permission` **同一份结构**
   * （`ports/config/permissionConfig.ts` 单一真源），由宿主经既有合并路径（FileConfig → 本配置）
   * 透传，再由 `ConfigBuilder.buildApprovals` 装配成 `RuleApproval`。
   *
   * 装配口径（2026-12-11 接线）：
   * - 只给本段（无 `approvals` 端口）⇒ `RuleApproval`，规则 = `BUILTIN_APPROVAL_RULES` + 用户
   *   `rules`，`defaultDecision` 缺省 **deny**；
   * - 同时给 `approvals` 端口与本段 ⇒ `CONFIG_ERROR`（拒绝静默覆盖，见 buildApprovals 的两种修法）；
   * - 都不给 ⇒ 现状 `DenyApproval`（fail-closed，行为不变）。
   *
   * **刻意不进 `ResolvedConfig`**：本段是**装配期输入**，装配产物已是 `config.approvals` 端口。
   * 若把它原样带到已解析配置上，工作区重基（`ConfigRebase.forWorkspace` 保留 `approvals`）
   * 再装配时会同时看到「已装配端口 + 本段」⇒ 命中上一条冲突而误判为配置错误。
   */
  readonly permission?: PermissionConfig | undefined;
  /**
   * R1 一等 interrupt/resume（声明式开关）：true 时审批等待超时**挂起**（回合以
   * interrupted + pendingRequests 收尾，宿主经 resumeSuspended 注入结论续跑）；
   * 缺省 undefined / false = 超时 deny（既有行为）。判定单一出口见
   * `ApprovalSuspendPolicy`（本字段显式值优先于 `ATTESTKERN_APPROVAL_SUSPEND` 环境变量）。
   */
  readonly approvalSuspend?: boolean | undefined;
  /**
   * 挂起审批的恢复有效期（毫秒，SA-02）：挂起项携带 `expiresAtMs = 挂起时刻 + 该值`，
   * 逾期后恢复入口拒绝该决定（授权语境过期，须作为新动作重新审批）。
   * 缺省 24h（门禁常量）；`<= 0` 不设有效期。
   */
  readonly approvalResumeTtlMs?: number | undefined;
  /** 智能模型路由（#B4，可选）：配置后以 ModelRouter 替换默认 model 适配器，按策略在 entries 间路由（fail-closed）。 */
  readonly modelRouter?: ModelRouterConfig | undefined;
  /**
   * 厂商预设覆盖（与 `attestkern.json` 的 `providerPresets` 同形；2026-12-12 CR4）。
   *
   * `modelRouter` 条目按 `provider` 取端点/适配器/`needsKey` 时**必须**用本覆盖求解，
   * 否则用户写下的自建网关覆盖会被静默忽略：条目仍取内建公网端点，凭据被发往
   * `api.deepseek.com` 之类主机（而报错文案还在教用户用 `providerPresets` 覆盖）。
   * 语义与 `ModelShortcutResolver.resolve(shortcut, overrides)` 同源：同 id 整条替换、新 id 追加。
   */
  readonly providerPresets?: readonly ProviderPresetConfig[] | undefined;
  /** 模型调用重试（#M6 + M19，**默认开**）：对 429/5xx/网络抖动按指数退避自动重试；显式 `false` 关闭。 */
  readonly modelRetry?: boolean | undefined;
  /** 模型重试最大次数（#M6，默认 3，含首次）。 */
  readonly modelRetryMaxAttempts?: number | undefined;
  /** 模型重试基础退避毫秒（#M6，默认 500）。 */
  readonly modelRetryBaseDelayMs?: number | undefined;
  /** 模型调用熔断开关（F3，默认开）：下游连续失败达阈值即开路，冷却期快速失败、冷却后半开探测。 */
  readonly modelCircuitBreaker?: boolean | undefined;
  /** 熔断开路阈值（连续失败次数，默认 5）。 */
  readonly modelCircuitBreakerThreshold?: number | undefined;
  /** 熔断开路冷却毫秒（默认 30000）。 */
  readonly modelCircuitBreakerOpenMs?: number | undefined;
  /** Agent 密码学身份配置（#S33，可选）：声明 Ed25519 私钥（PKCS#8 der base64）与 runtime id；不配则每次运行生成临时身份、且不注册 `agent_identity` 工具。无第三方依赖（仅 Node 内置 node:crypto）。 */
  readonly agentIdentity?: AgentIdentityConfig | undefined;
  /** 回合级变更追踪（#M5，默认开）：写类工具前后取样，回合结束广播 unified diff 事件。 */
  readonly turnDiff?: boolean | undefined;
  /**
   * 审计记录（AAT / Rule Provenance，默认关）：开启后每次工具门禁裁决写一条执行前
   * `decision` 审计记录（追加式 `audit` 事件，链式哈希），供 AAT 导出/复核。
   *
   * 库级默认关是「零行为变更」纪律；`AttestKernel.create()` 缺省开启（一次接入的审计姿势）。
   * `false` 显式关闭；审计链坏掉时 fail-closed（不静默续链）。
   */
  readonly auditRecords?: boolean | undefined;
  /**
   * 审计记录里的授权主体（principal，可选）：AAT 的 `principal` 字段来源。
   * 缺省 undefined = 未记录（AAT 导出会如实标 `principal_missing`，不伪造）。
   */
  readonly auditPrincipal?: string | undefined;
  /**
   * 上下文污点隔离（CTA）生效模式：`off` 不跑 / `shadow` 记录不拦 / `enforce` 无 step-up 回执即拒。
   * 库级默认关；`AttestKernel.create()` 缺省 `shadow`（先攒误报，再按动作类升 enforce）。
   */
  readonly ctaMode?: CtaMode | undefined;
  /** step-up 回执端口（CTA `enforce` 档必需；缺省无回执 ⇒ 染污的写/执行一律拒）。 */
  readonly ctaStepUp?: StepUpPort | undefined;
  /**
   * 效果日志（默认关；`AttestKernel.create()` 缺省开）：有副作用的工具执行前写 intent、
   * 执行后写 result，resume 时据此区分 completed / retry_safe / unknown。
   */
  readonly effectJournal?: boolean | undefined;
  /** MCP Tasks 任务端口（注入后 mcpServe 暴露 tasks/*；缺省不声明）。 */
  readonly mcpTasks?: McpTaskPort | undefined;
  /** MCP CTA 校验端口（注入后 mcpServe 校验 `_meta.ctxIsolation`）。 */
  readonly mcpCta?: McpCtaPort | undefined;
  /** 委托令牌（可选；子代理/工作流运行时注入后，工具层按 scope 再收窄）。 */
  readonly delegation?: DelegationToken | undefined;
  /** 委托签名身份（自动签发子令牌/执行期验签用；缺省复用 `agentIdentity`）。 */
  readonly delegationSigner?: AgentIdentityPort | undefined;
  /** 自动签发根令牌的主体（缺省 `local`）。 */
  readonly delegationPrincipal?: string | undefined;
  /** 跨 issuer 委托信任根（kid → verifier）。 */
  readonly delegationTrust?: DelegationTrustStore | undefined;
  /** 委托吊销表（tokenId → revoked）。 */
  readonly delegationRevocations?: DelegationRevocationPort | undefined;
  /** 共享委托预算（父子复用同一计数器；缺省按 token 新建）。 */
  readonly delegationUsage?: DelegationUsage | undefined;
  /** 长期记忆默认在进程内，注入自定义端口可替代默认实现。 */
  readonly longTermMemory?: LongTermMemoryPort | undefined;
  /** 显式指定长期记忆落盘路径才启用持久化，路径相对工作区解析，禁止越界。 */
  readonly longTermMemoryPath?: string | undefined;
  /** 记忆治理（默认开；显式 false 关闭）：自动 provenance + 写入准入（重复/注入拒绝）。 */
  readonly longTermMemoryGovernance?: boolean | undefined;
  /** 长期记忆强制作用域（用户/租户 id）；配置后所有读写与召回只可见本域事实。 */
  readonly longTermMemoryScope?: string | undefined;
  /** 回合末自动固化，显式开启且有模型时生效。 */
  readonly memoryConsolidate?: boolean | undefined;
  /** 每回合蒸馏最多沉淀事实数（#S28，默认 8）。 */
  readonly memoryConsolidateMaxFacts?: number | undefined;
  /**
   * 是否把 `tool_result` 输出并入记忆蒸馏文本（**默认 false ＝ 排除**，G9/M3 投毒闸）。
   *
   * 默认关闭是刻意的：工具输出是不可信内容的天然载体，而抽取提示恰恰要"环境事实、踩过的坑"——
   * 那是指令文本的最佳伪装位，入库后会被 primer 回灌进后续每个会话。
   * 开启后该回合抽出的事实会被标 `trust: 'untrusted'`，回灌时带来源警示。
   */
  readonly memoryIncludeToolOutput?: boolean | undefined;
  /** 长期记忆落盘加密（#4.4 Vault 集成，指定落盘路径时默认开启）：开启后用 AES-256-GCM 逐行加密 memory.jsonl。 */
  readonly longTermMemoryEncryption?: boolean | undefined;
  /** 加密密钥文件路径（#4.4）：缺省为 <workspace>/.attestkern/longterm/memory.key，首次使用自动生成。 */
  readonly longTermMemoryKeyFile?: string | undefined;
  /** 成本硬预算（#S29，USD）：设正数后按路由定价累计模型花费，越上限即熔断（fail-closed 阻断后续调用）。0 / 不设为关闭。 */
  readonly costBudgetUsd?: number | undefined;
  /** 确定性读缓存（M56）：开启后白名单内纯读工具（read_file/glob/grep/list_dir）按 (tool, args, 工作区写代次) 记忆命中；任何写提交全量失效。作用于内核内置工具注册表（宿主自备端口不包）。 */
  readonly toolCache?: ToolCacheConfig | undefined;
  /** 回合成本信封（M57，USD）：设正数后**每个回合**独立记账（以全局预算计量的基线差分为准），回合内花费超信封即停止该回合（事件如实留痕），全局预算不受影响。0 / 不设为关闭。读数来自 costBudgetUsd 的计量桥端口——需同时配置 costBudgetUsd 才有读数。 */
  readonly turnCostEnvelopeUsd?: number | undefined;
  /** 自定义路由定价表（#S29，USD / 百万 token）：键为模型名（精确或前缀匹配），叠在默认表之上。 */
  readonly routePricing?: Record<string, RoutePrice> | undefined;
  /** 预算耗尽行为（#S29，默认 'fail'）：'fail' 抛错阻断；'warn' 仅回调不阻断（软预算，仅观测）。 */
  readonly costBudgetOnExceed?: 'fail' | 'warn' | { readonly mode: 'fail'; readonly pendingLimit: number } | undefined;
  /** 软阈值比例（P5，相对硬预算，默认 {@link DEFAULT_SOFT_RATIO}）：达该比例即置位「建议降级」信号。 */
  readonly costBudgetSoftRatio?: number | undefined;
  /** 自主目标循环最大迭代次数（#S30，默认 10）：run_goal 工具与 CLI goal 子命令的默认上限。 */
  readonly goalMaxIterations?: number | undefined;
  /** LSP 代码导航服务器配置（#S32，可选）：声明如何启动外部语言服务器；不配则 LSP 工具不注册。无第三方依赖——服务器由用户自备（如 typescript-language-server）。运行时端口见 `ResolvedConfig.lsp`。 */
  readonly lspServer?: LspServerConfig | undefined;
  /** 工具输入实时观察端口（#B3，可选）：注入自定义实时视图（TUI / web）以渐进渲染工具参数；不配则由 createRuntime 默认 ConsoleLiveView（TTY 实时刷新）。 */
  readonly live?: ToolInputSink | undefined;
  /** 进化闭环控制器（P1，可选）：注入后 Agent 任务完成后可在 fail-closed 门禁下跑发现→评估→晋升；缺省不启用，零破坏。 */
  readonly evolution?: EvolutionController | undefined;
  /**
   * (U4 升格) RLVR 进化闭环：启用时运行时自动构造「可验证门禁 + RLVR sample-filter-replay」控制器，
   * 取代/补充 `evolution` 注入。每个过门禁的候选再跑一轮 StarPO 采样→可验证奖励（编译/测试绿度）打分→
   * 绿样本进回放缓冲，仅「绿」样本才晋升。缺省关，零破坏。
   */
  readonly evolutionRlvr?: EvolutionRlvrConfig | undefined;
  /**
   * 提示注入护栏（opt-in，默认关）：开启后工具结果进模型上下文前做确定性指令注入扫描，
   * 命中即隔离（不喂给模型）。无第三方依赖、纯规则启发式。
   *
   * **失败方向按模式区分（2026-11-07 审计 P1-45 修正账面）**：`enforce` 档扫描器自身异常时
   * **fail-closed 隔离**（否则「扫描器坏了」=「护栏不存在」）；`shadow` 档只记不改，异常时
   * 原样放行以守住「不改行为」契约；`off` 档根本不跑。旧注释写「失败开放」与实现不符。
   */
  readonly promptInjectionGuard?: boolean | EnforcementMode | undefined;
  /** 能力数据流防火墙（M59，CapFlow）：`mode` 缺省 off（零行为变更）；shadow 留证放行、enforce 拒绝。策略默认 `defaults/capflow-policy.json`（external→mutating→deny），`policyPath` 可指向自定义文件（不合 Schema 启动即抛）。 */
  readonly capflow?: CapFlowConfig | undefined;
  /**
   * 检索供给段（M60）：推入式会话历史检索供给。`mode` 缺省 off（零行为变更）；
   * 开启后每步按 `maxSnippets`/`maxTokens` 预算注入唯一 system 尾消息。
   * 出厂值在 `defaults/kernel/retrieval-context.json`；严格校验见 `config/retrievalContextConfigValidator`。
   */
  readonly retrievalContext?: RetrievalContextConfig | undefined;
  /**
   * 语义召回段（M61）：`mode` 缺省 off（纯 BM25 零开销）；on 构造嵌入适配器并启用混合检索。
   * 嵌入器缺失/失败 ⇒ BM25-only 降档 + `SEMANTIC_RECALL_DEGRADED` 入诊断（不静默假装在位）。
   * 出厂值在 `defaults/kernel/semantic-recall.json`；严格校验见 `config/semanticRecallConfigValidator`。
   */
  readonly semanticRecall?: SemanticRecallConfig | undefined;
  /**
   * 上下文工程策略段（M63）：降档阶梯的声明式面（缺省两级全关 = 当前行为显式快照）。
   * 各轴既有配置键（compaction 系 / retrievalContext / memoryConsolidate）不重复；本段只补
   * 「软预算越档时逐级收紧」的组合编排。出厂值在 `defaults/kernel/context-policy.json`；
   * 严格校验见 `config/contextPolicyConfigValidator`。
   */
  readonly contextPolicy?: ContextPolicyConfig | undefined;
  /**
   * 注入护栏弱证据处置策略（P4 升档旋钮，可选）：`enforce` 档下弱规则命中（`severity: 'weak'`）
   * 按本策略决定——`'block'` 隔离、`'observe'` 仅记录不隔离（降误伤）。缺省 undefined 视作 `'block'`，
   * 保持既有 enforce 语义（强弱都拦）。强规则命中（`severity: 'strong'`）恒隔离，不受本策略影响。
   */
  readonly promptInjectionGuardWeakPolicy?: 'block' | 'observe' | undefined;
  /**
   * 注入护栏各来源信任级弱证据阈值覆盖（P4 升档旋钮，可选）：`Partial<Record<ContentTrustTier, number>>`，
   * 未给的档沿用 `ToolOutputTrust` 内置基线（external/unknown=1、file=2、local=3）。改变「弱证据达到
   * 多少条才判为注入」的灵敏度。
   */
  readonly promptInjectionGuardThresholds?: Partial<Record<ContentTrustTier, number>> | undefined;
  /**
   * （P3）自验证回环（opt-in，默认关）：开启后**写类工具改写源码**时自动跑受限测试命令，
   * 把失败摘要回灌到该次工具结果（模型同一步即知「改坏了」），并复用 `SelfChecklist` 做假完成探测。
   *
   * 生效还须**仓库有测试症状**（`package.json` 含 `scripts.test`），否则静默不启用。
   * 纪律：不进主门禁、可关、有超时与预算上限（见各字段默认值）。
   */
  readonly selfVerify?: SelfVerifyConfig | undefined;
  /** （Laya 战略线）决策引擎：用本地 System-1 推理替代 LLM 长推理做高频结构化判断。默认 off（零行为）。 */
  readonly decisionEngine?: DecisionEngineConfig | undefined;
  /**
   * 决策引擎实现（可选注入）。**内核不再内置厂商绑定实现**：`adapters/laya` 已于 2026-11-03
   * 迁回应用仓库。`decisionEngine.mode` 非 `off` 时必须注入本字段，否则 `ConfigFactory.build`
   * 直接报错——宁可启动失败，也不静默丢弃「你配置了引擎」这件事。
   */
  readonly decisionEnginePort?: DecisionEngine | undefined;
  /** AuthZEN 1.0 运行时策略组合器（可选；外部 PDP 仅可在内置 ToolGate 之上收紧）。 */
  readonly authZenPolicy?: AuthZenPolicyConfig | undefined;
  /** 初始技能池（可选）：受种进内置 SkillRegistry，供 CRISPR 编辑与相变固化复用。缺省空池。 */
  readonly skills?: readonly Skill[] | undefined;
  /**
   * 是否允许自动发现工作区 `SKILL.md`（可选，**缺省 false**，需显式开启）。
   *
   * 2026-12-12 CR4：缺省值从 true 改为 false。项目技能正文会注入系统提示，等于让
   * 「clone 一个仓库并启动」的仓库作者写系统提示；而此前契约说「生产 CLI 在未信任工区
   * 显式传 false」，实际全仓无任何生产点会传——闸门空转。现在只有显式 `true` 才扫描
   * （信任工区的宿主可自行开启）。
   */
  readonly allowWorkspaceSkills?: boolean | undefined;
  /**
   * `ffmpeg`/`ffprobe` 的显式路径。全字段可选，缺省见 `MediaConfigResolver` 的默认值
   * （配置 > 环境变量 > 内置默认，且数值一律收敛到安全区间）。
   *
   * 配置文件（`attestkern.json` 的 `media` 键）与 CLI 共用同一份结构，故这里不再拆成
   * 十几个扁平旗标 —— 但字段仍逐个声明（不是 `Record<string, unknown>`），
   * 未知子键会被 `ConfigError` 拒绝，避免「写错了却不生效」。
   */
  readonly media?: MediaAnalysisConfig | undefined;
  /**
   * 插件体系段（M22 迁回）：`enabled !== true` 即整个切片 undefined（加载外部代码是 opt-in）；
   * 权限白名单缺省 denyAll，`permissions` 显式列出才放行（值域由 `PluginConfigValidator` 核对）。
   */
  readonly plugin?: PluginConfig | undefined;
  /**
   * 统一资产协议（Wave B · ADR-0009）：启用后装配 L1 资产层——类型注册表（Skill / WorkflowTemplate）
   * + 绞杀者注册表（内部持既有 `SkillRegistry`，注入路径逐位不变）+ 通用评估器。
   * 缺省关（`enabled !== true` ⇒ 本切片 undefined，零行为变更）。
   */
  readonly capability?: CapabilityConfig | undefined;
  /**
   * SSRF / 出站策略表（2026-09-22 配置化）：元数据主机 / 内网域名后缀 / IPv4 网段。
   * 缺省用内置默认档（与历史行为逐字一致）；消费方用 `security/ssrfPolicy.resolveSsrfPolicy` 解析。
   */
  readonly ssrfPolicy?: SsrfPolicyConfig | undefined;
  /**
   * 运维限制段（2026-10-30 数据化）：HTTP 传输面与网页预览源的超时 / 连接数 / 体积上限。
   *
   * 出厂值与环境变量名在 `defaults/limits.json`；消费方用 `util/runtimeLimits.ts` 的
   * `RuntimeLimits.resolve(config.limits)` 解析（优先级：本段 > 环境变量 > 数据默认值）。
   * 缺省 = 全默认（零配置行为与迁移前逐字一致）。
   */
  readonly limits?: RuntimeLimitsConfig | undefined;
  /**
   * 插话词表段（2026-11-07 配置化）：打断词 / 关联词 / 确认句正则 / 停用词 / 三个判定旋钮。
   *
   * 出厂词表在 `defaults/interjection.json`（改数据不改代码）；本段逐键**替换**（不是合并），
   * 缺省键回落出厂值，消费方用 `core/steering/interjectionLexicon` 的
   * `InterjectionLexicon.resolve(config.interjection)` 解析。缺省 = 全默认（零配置行为与
   * 迁移前逐字一致）。
   */
  readonly interjection?: InterjectionConfig | undefined;
  /**
   * 校准自主性（M45，缺省关）：开启后审批端口包一层共形风险控制装饰器——校准充分且
   * 风险分低于阈值的审批升级直接放行（分布无关保证见 `ConformalRiskCalibrator`）。
   * 绝对面（沙箱/计划/污点/委托/规则 deny）永不放松。缺省值在 `defaults/kernel/calibratedAutonomy.json`。
   */
  readonly calibratedAutonomy?: CalibratedAutonomyConfig | undefined;
  /**
   * (F3 RBAC-lite) 角色门禁：`{ enabled, role, roles? }`。
   *
   * 缺省 / `enabled !== true` ⇒ **零行为变更**（不注入角色策略，`ToolGate` 完全跳过角色门禁）。
   * 消费方：`Runtime.createRuntime` 构造 `RbacPolicy` 并交给 `ToolGate` 作为**第三道门**。
   */
  readonly rbac?: RbacConfig | undefined;
  /** (P4, I-P4-3) 长期运行遥测端口：配置后 SparkController 每轮 cycle 落盘一条 production 观测，供后续参数收紧回填。缺省不采集，零破坏。 */
  readonly runtimeTelemetry?: RuntimeTelemetryPort | undefined;
}
