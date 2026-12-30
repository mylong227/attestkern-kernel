import type { RuntimeStartupPolicy } from '../runtime/runtimeStartupPolicy.ts';
import type { ApprovalPort } from '../runtime/approval/approvalPort.ts';
import type { EventPort } from '../runtime/eventPort.ts';
import type { ModelPort } from '../model/model.ts';
import type { BudgetSnapshot } from '../model/budgetSnapshot.ts';
import type { SandboxPort } from '../runtime/sandbox/sandboxPort.ts';
import type { StoragePort } from '../memory/storage/storagePort.ts';
import type { SpillPort } from '../memory/spill/spillPort.ts';
import type { ToolPort } from '../tool/tool/toolPort.ts';
import type { EscalationPort } from '../runtime/escalation/escalationPort.ts';
import type { NativeToolRunner } from '../native/nativeToolRunner.ts';
import type { ToolResultSpillerPort } from '../context/toolResultSpillerPort.ts';
import type { LongTermMemoryPort } from '../memory/longTermMemory/longTermMemoryPort.ts';
import type { PlanPort } from '../runtime/plan/planPort.ts';
import type { SupervisorPort } from '../runtime/supervisor/supervisorPort.ts';
import type { CapFlowPort } from '../security/capflow/capFlowPort.ts';
import type { ToolResourceGatePort } from '../runtime/toolResourceGatePort.ts';
import type { TodoPort } from '../runtime/todo/todoPort.ts';
import type { UserResponder } from '../runtime/userResponder/userResponder.ts';
import type { DelegationToken } from '../runtime/delegation/delegationToken.ts';
import type { DelegationTrustStore } from '../runtime/delegation/delegationTrustStore.ts';
import type { DelegationRevocationPort } from '../runtime/delegation/delegationRevocationPort.ts';
import type { DelegationUsage } from '../runtime/delegation/delegationUsage.ts';
import type { AgentIdentityPort } from '../runtime/agentIdentity/agentIdentityPort.ts';
import type { RolePolicyPort } from '../security/rolePolicy/rolePolicyPort.ts';
import type { CtaMode } from '../security/contextTaint/ctaMode.ts';
import type { StepUpPort } from '../security/contextTaint/stepUpPort.ts';
import type { AuthZenPolicyEvaluator } from '../security/authzen/authZenPolicyEvaluator.ts';

/**
 * @beta
 * 子智能体所需的最小端口集合。
 * 存在的意义：`ConfigFactory.defaultTools` 需要在运行时装配完成之前就注册 subagent 工具，
 * 而编排器又依赖工具端口——直接依赖 `AttestRuntime` 会形成循环依赖，故投影为最小集。
 */
export interface SubagentPortsShape {
  readonly startup?: RuntimeStartupPolicy | undefined;
  readonly model: ModelPort;
  readonly parentBudget?: () => BudgetSnapshot;
  readonly requireParentVerification?: boolean;
  readonly tools: ToolPort;
  readonly storage: StoragePort;
  readonly events: EventPort;
  readonly sandbox: SandboxPort;
  readonly approvals: ApprovalPort;
  /** 升级审批端口（#G3/G4）：沙箱拒绝时咨询，决定是否提权重试。 */
  readonly escalation: EscalationPort;
  /** 提权后的复核沙箱（#G3/G4，默认无沙箱）：escalate 裁决后以此复核放行。 */
  readonly elevatedSandbox: SandboxPort;
  readonly spill: SpillPort;
  readonly spiller: ToolResultSpillerPort;
  readonly workspaceRoot: string;
  readonly maxSteps: number;
  /** 长期记忆端口（#S28）：与父共享，使子代继承跨会话持久记忆读写。 */
  readonly longTermMemory: LongTermMemoryPort;
  /** 长期记忆强制作用域（用户/租户）；子代工具沿用父级，避免跨域召回。 */
  readonly longTermMemoryScope?: string | undefined;
  /** 自主目标循环默认最大迭代次数（#S30，供 run_goal 工具读取）。 */
  readonly goalMaxIterations: number;
  readonly native?: NativeToolRunner | undefined;
  /**
   * 计划端口（可选）：子代门禁须与父级共用同一计划状态源。
   *
   * 存在理由（2026-10-01 审计）：子代原先硬编码 `plan: undefined` + `planMode: false`，
   * 于是「`--plan` 只读规划模式」在委派路径上被完全绕过 —— 模型只要调一次 `subagent` /
   * `run_workflow` / `run_goal` 就能落盘，而子代事件走独立 bridge，主会话侧完全静默。
   * 更隐蔽的是 `ToolGate` 的 plan 拦截要求 `plan !== undefined`，故「只继承 planMode 不继承
   * plan」同样拦不住，两者必须成对透传。
   */
  /** RBAC 角色策略：子代与 run_code 内层门禁必须继承，否则 editor 可经委派调用治理工具。 */
  readonly rolePolicy?: RolePolicyPort | undefined;
  /** 当前角色名（与 rolePolicy 成对生效）。 */
  readonly role?: string | undefined;
  readonly plan?: PlanPort | undefined;
  /**
   * 是否处于计划模式（可选，缺省 false）：父级开启时子代必须继承，否则只读语义失效。
   */
  readonly planMode?: boolean | undefined;
  /**
   * 航天级监督内核（可选）：父级把它置于审批/沙箱/计划之前做确定性否决；子代原先整体缺省，
   * 导致 safe/locked 模式下子代工具失败既不进健康监控、也不受确定性否决约束。
   */
  readonly supervisor?: SupervisorPort | undefined;
  /**
   * 能力数据流防火墙评估器（M100，可选）：父级构造的**共享实例**（含树级能力台账）——
   * 子代复用同一实例 ⇒ 父能力集对子可见（污点跨边界传播）、子 observe 写同一台账
   * （感染双向）。缺省 undefined = capflow 未配置（子代执法面外，零行为变更）。
   */
  readonly capflowAssessor?: CapFlowPort | undefined;
  /**
   * 工具级资源域闸（可选，2026-10-28 BLOCKERS §5）：**必须透传父级的进程级单例**——
   * 子代理与父会话并发调 browser 工具时的跨会话互斥依赖共享锁表；不透传则子代自建
   * 闸（锁表只对子代有效），跨会话互斥失效。
   */
  readonly toolResourceGate?: ToolResourceGatePort | undefined;
  /**
   * 子代系统提示片段（可选，缺省无）。
   *
   * 存在理由（2026-10-06 第六十一轮真实模型跑测实测）：`SubagentRuntimeFactory` 原先把子代
   * `fragments` 留空，于是子代**没有任何系统提示**——事件里的 `context.tokens.systemPrompt`
   * 实测为 **0**（同一台机上主会话是 740）。后果不是"少点风格"，而是**少掉运行环境**：子代在
   * Windows 上照着训练语料的 POSIX 假设连发 `pwd` / `ls -la`，被 `cmd.exe` 回「不是内部或外部命令」，
   * 于是**把"命令不存在"误判成"隔离环境 shell 不可用"**，并把这条错误结论回传给主代理
   * （主代理照抄进了最终答复）。故由组合根注入**运行环境那一段**（不是主会话的整段编码 SOP——
   * 子代工具集是裁剪过的，整段 SOP 会指向它没有的工具）。
   */
  readonly fragments?: readonly string[] | undefined;
  /**
   * 待办端口（可选，2026-11-01 接线收口）：**必须与 `todo_write` 工具写入的端口同源**。
   *
   * 存在理由：TurnRunner 的「待办未完成纠偏」读 `config.todo`，而工具写的是装配期捕获的
   * 进程级单例（MemoryTodo 按会话分桶）。子代原先自 new 一个空 MemoryTodo ⇒ 子代写完待办
   * 后，自己循环里的纠偏永远读到空表——「把计划写完当任务做完」的纠偏对所有派生链路静默失效。
   * 与 `plan` 的透传口径对齐（plan 就是这样透传的）。
   */
  readonly todo?: TodoPort | undefined;
  /**
   * 用户回答端口（可选，2026-11-01 接线收口）：透传父级的真实 responder。
   *
   * 子代**不重建工具**（复用父 registry 实例），`ask_user` 当前实际走父级 responder，本字段
   * 硬编码静默实现暂无消费者；但一旦有人从子代 config 重建工具集，硬编码的
   * `DefaultUserResponder` 会让提问立即退化为占位答案。透传父级值，消灭这颗未来雷。
   */
  readonly userResponder?: UserResponder | undefined;
  /** 委派令牌（可选；子代 runtime 注入到 ToolContext，工具层按 scope 收窄）。 */
  readonly delegation?: DelegationToken | undefined;
  /** 委派签名身份（自动签发子令牌/执行期验签）。 */
  readonly delegationSigner?: AgentIdentityPort | undefined;
  /** 自动签发根令牌的主体。 */
  readonly delegationPrincipal?: string | undefined;
  /** 跨 issuer 委托信任根。 */
  readonly delegationTrust?: DelegationTrustStore | undefined;
  /** 委托吊销表。 */
  readonly delegationRevocations?: DelegationRevocationPort | undefined;
  /** 共享委托预算（父 Agent 的计数器；子代复用同一对象）。 */
  readonly delegationUsage?: DelegationUsage | undefined;
  /**
   * 审计记录开关（可选）：父级开启时子代必须同样开启，否则委派出去的工具调用
   * 只有会话事件、没有 decision/AAT 记录（审计链在一步委派处断开）。
   */
  readonly auditRecords?: boolean | undefined;
  /** 审计主体（与 `auditRecords` 成对透传）。 */
  readonly auditPrincipal?: string | undefined;
  /**
   * CTA 生效模式（可选）：子代是独立 runtime，缺省 `undefined` 会在执行层被解析成
   * `off`——父级 `enforce` 的污点隔离在委派一步被清零（fail-open）。
   */
  readonly ctaMode?: CtaMode | undefined;
  /** CTA step-up 回执端口（enforce 档必需；与父级共享）。 */
  readonly ctaStepUp?: StepUpPort | undefined;
  /** 效果日志开关（resume 时区分 completed / retry_safe / unknown）。 */
  readonly effectJournal?: boolean | undefined;
  /** AuthZEN 运行时策略组合器：子代门禁继承同一收紧策略，避免委派绕过企业 PDP。 */
  readonly authZenPolicy?: AuthZenPolicyEvaluator | undefined;
  /** 回合 token 预算（与父级同一口径，避免子代预算脱钩）。 */
  readonly turnTokenBudget?: number | undefined;
}
