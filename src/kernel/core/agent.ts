import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { FileAttachment, ImageContent } from '../../contracts/ports/model/model.ts';
import type { DelegationUsage } from '../../contracts/ports/runtime/delegation/delegationUsage.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';

import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow/capFlowPort.ts';
import type { HostEnv } from '../../contracts/ports/host/hostEnv.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { ConfigView } from '../../contracts/ports/config/configSections/configView.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { TokenEstimatorCalibrator } from '../context/tokenEstimatorCalibrator.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
import type { AuthorizationLedgerPort } from '../../contracts/ports/receipts/authorizationLedgerPort.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import { CapabilityLedger } from '../security/capabilityLedger.ts';
import { CapFlowPolicy } from '../security/capflowPolicy.ts';
import { EnforcementModeResolver } from '../security/enforcementModeResolver.ts';
import { ToolIntentPolicy } from '../security/toolIntentPolicy.ts';
import { SkillRegistry } from '../skill/skillRegistry.ts';
import { Id } from '../util/id.ts';
import { log, Logger } from '../util/logger.ts';
import type { ReasoningEffort } from '../util/reasoningBudget.ts';
import { WorkspaceIdentity } from '../util/workspaceIdentity.ts';
import type { SessionTurnInput } from "./agent/sessionTurnInput.ts";
import { AgentSessionRuntime } from './agentSessionRuntime.ts';
import { AgentStepAssembler } from './agentStepAssembler.ts';
import { AgentTurnFinalizer } from './agentTurnFinalizer.ts';
import { AgentTurnSetup } from './agentTurnSetup.ts';
import { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import { AgentResultMapper } from './agent/agentResultMapper.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { CheckpointManager } from './checkpointManager.ts';
import { EffectJournal } from './effectJournal.ts';
import { LongHorizonCoordinator } from './longHorizonCoordinator.ts';
import { CancellationToken } from './loop/cancellationToken.ts';
import type { EventPersister } from './loop/eventPersister.ts';
import {
PlanningDirective,
TaskComplexityClassifier,
} from './planning/taskComplexityClassifier.ts';
import { RunManifestBuilder } from './runManifestBuilder.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import type { Session } from './session/session.ts';
import type { SessionScopedState } from './session/sessionScopedState.ts';
import { SessionStateStore } from './session/sessionStateStore.ts';
import { SessionInjector } from './sessionInjector.ts';
import { SessionRecorder } from './sessionRecorder.ts';
import { InterjectionClassifier, type InterjectionDecision } from './steering/interjectionClassifier.ts';
import { InterjectionLexicon } from './steering/interjectionLexicon.ts';
import { SteeringQueue } from './steering/steeringQueue.ts';
import { ToolExposurePlanner } from './toolExposurePlanner.ts';
import type { TurnOutcome } from './turnRunner.ts';
import { TurnRunner } from './turnRunner.ts';

/**
 * 回合时限默认值：30 分钟软提醒 + 8 小时硬熔断（LR-05，2026-10-20 从 1 小时提高）。
 *
 * 为什么要有默认（2026-10-20）：`maxSteps=0`（不设步数上限）且 `ATTESTKERN_LOOP_MAX_MS` 默认关闭时，
 * 一个回合唯一的刹车是「模型自己愿意收尾」。实测 20 分钟级任务已经出现，长会话需要一个
 * **可预期的最坏情况**。软提醒只注入一条「开始收尾」消息，不打断；硬熔断才终止。
 * 可用 `ATTESTKERN_LOOP_SOFT_MS=0` / `ATTESTKERN_LOOP_MAX_MS=0` 分别关闭。
 */

// AgentResult 契约已上移至 ports/agent.ts（端口契约），此处 re-export 以保公开 API 稳定。
export type { AgentResult };

import type { SessionTurnFinish } from "./agent/sessionTurnFinish.ts";

/**
 * @beta
 * Agent：事件溯源式回合执行器（模型 → 工具 → 审批 → 沙箱 → 回灌 → 收敛）。
 */
export class Agent implements AgentPort {
  /** 启动期环境快照（组合根注入；缺省回退当前 env 取快照，兼容直接构造的测试夹具）。 */
  private readonly environment: NodeJS.ProcessEnv;
  /** 环境作用域端口（阶段4-d-5）：组合根注入，run 期间经它建立每回合 env 隔离；缺省回退 KernelEnv。 */
  private readonly envPort: HostEnv | undefined;
  /** 核心运维开关：组合根注入的启动期快照（不再自行重读 env；构造体内赋值）。 */
  private readonly flags: RuntimeFlagsPort;
  /** 配置分区视图（首次读取构造，随后复用；避免每次读配置都重算 Pick）。 */
  private configView: ConfigView | undefined;

  /** 当前配置的 7 分区只读视图。 */
  private get sections(): ConfigView {
    this.configView ??= ConfigSections.view(this.runtime.config);
    return this.configView;
  }
  /** 在跑会话运行时（登记 / 取消 / write-behind / 回卷生命周期，按 sessionId 隔离）。 */
  private readonly sessions: AgentSessionRuntime;
  /**
   * 会话级跨回合状态（前缀计量 / 工具稳定集）。Agent 实例持有，无进程级静态状态；
   * Runtime 之间、Agent 之间天然隔离。
   */
  private readonly sessionStates = new SessionStateStore(
    SessionStateStore.MAX_SESSIONS,
    (sessionId) => this.sessions.has(sessionId),
  );
  /** 回合中 steering 队列（A8）：只入队，TurnRunner 在步边界消费。 */
  public readonly steering = new SteeringQueue();
  /**
   * 会话开场注入器（技能 + 可选长期记忆 primer）。
   *
   * 2026-10-03 拆分：这三项注入此前是本类的 5 个私有方法，把 `Agent` 推过编码标准的上帝类阈值
   * （>25 方法）。它们只做「往 recorder 追加 system 事件」、依赖面只有技能注册表与长期记忆端口，
   * 与主循环无耦合 ⇒ 拆到 `SessionInjector`，`Agent` 回到 23 个方法。
   */
  private readonly injector: SessionInjector;
  /** 自动检查点（LR-06）：每 20 步落一次事件检查点；失败只告警，不阻断主流程。 */
  private readonly autoCheckpoints: CheckpointManagerPort;
  /**
   * token 估算校准器（CTX-02，2026-10-21）：同一实例同时喂给 `StepRunner`（记录
   * 估算 vs 实际）与 `ContextCompactor`（按 factor 修正自动窗口阈值）。
   */
  private readonly calibration = new TokenEstimatorCalibrator();
  /** 校准单元 sidecar 增量状态（M47；会话级，跨回合保留基线）。 */
  private readonly calibrationUnitsJournal = new CalibrationUnitsJournal();
  /**
   * 长时程协议协调器（P0-2/P1-2，2026-10-24）：复杂任务开场 ensure 状态件并注入极简 primer，
   * 回合末把进度追加到 `.attestkern/tasks/<slug>/progress.md`，完成闸门外层补一道收尾检查清单。
   * 每会话记录在回合结束即释放（不跨回合持有状态）。
   */
  private readonly longHorizon: LongHorizonCoordinator;
  /** 委托调用预算（每个 Agent 一份；无 token 时 undefined）。 */
  private readonly delegationUsage: DelegationUsage | undefined;
  /**
   * 能力数据流防火墙（M59，每个 Agent 一份台账 + 一份策略）：`capflow.mode` 配置且非 off
   * 时构造；off/未配置为 undefined（零行为变更）。台账跨回合累积（会话事实源）。
   */
  private readonly capflowAssessor: CapFlowPort | undefined;
  /** 继承指令信道原文（M106，可选）：委托边显式携带的父代 task——子代 CFI 洗白源；根会话恒 undefined。 */
  private readonly capflowInheritedTask: string | undefined;
  /** 回合收尾协作者（R7 上帝类收口）：缓存读数/守卫、落盘反登记、进化闭环、失败留痕。 */
  private readonly finalizer: AgentTurnFinalizer;
  /**
   * 插话判定词表（M117 配置孤儿清偿）：`attestkern.json` 的 interjection 段首次有运行时
   * 消费者——出厂词表（defaults/interjection.json）+ 配置逐键覆盖解析成唯一实例。
   */
  private readonly interjectionLexicon: InterjectionLexicon;

  public constructor(
    /** 运行时组合根：提供模型、工具、审批、沙箱、存储、事件总线等全部依赖。 */
    private readonly runtime: AttestRuntime,
    /** 可选技能注册表：会话启动时按 prompt 匹配命中技能，渲染为 system 事件注入。 */
    skills?: SkillRegistry,
  ) {
    // 阶段 1 / M1：运维旋钮取组合根注入的启动期快照（测试夹具缺注入时回退当前 env）。
    this.flags = RuntimeFlags.resolve(runtime.flags);
    // 阶段2步骤4子项3：环境快照由组合根冻结注入；core 不再自行 KernelEnv.current() 冻结。
    // 阶段4-d-5：env 读取经宿主端口（runtime.host.env），缺注入时回退 KernelEnv 保持测试夹具零破坏。
    this.envPort = runtime.host?.env;
    this.environment = runtime.envSnapshot ?? Object.freeze({ ...(this.envPort?.current() ?? KernelEnv.current()) });
    // 缺省取**运行时组合根里那一份**（`ResolvedConfig.skillRegistry`，由 `assembleSkillStack` 装配）。
    // 为什么必须在这里兜底，而不是要求每个调用点显式传：实测 11 个 `new Agent(runtime)` 调用点里
    // **只有 1 个**（server 的 agentRuntimeHost）传了技能注册表 ⇒ 配置文件/CLI 受种的技能在
    // CLI、子代理、工作流、eval 等全部路径上**从不注入**（声明支持、全链路静默失效）。
    // 默认取运行时这份之后，任何新增调用点都不会再漏，也不需要各自记住这件事。
    this.injector = new SessionInjector({
      skills: skills ?? this.sections.platform.skillRegistry,
      longTermMemory: runtime.longTermMemory,
      ...(this.sections.memory.longTermMemoryScope !== undefined
        ? { memoryScopeId: this.sections.memory.longTermMemoryScope }
        : {}),
      trustedOnly: this.flags.trustedMemoryOnly,
      flags: this.flags,
      // R7 技能预授权（SEP-2640 `allowed-tools`）：运行时组合根持有的台账，
      // 每回合注入后登记受信技能的预授权；未接线时零行为变更。
      ...(runtime.skillPreapproval !== undefined
        ? { skillPreapproval: runtime.skillPreapproval }
        : {}),
    });
    this.autoCheckpoints = new CheckpointManager(runtime.storage, {
      workspaceRoot: this.sections.workspace.workspaceRoot,
      // 2026-12-12 CR3：自动恢复（`resume` 里的 `autoCheckpoints.recover`）必须能重放**文件**侧
      // 回滚。检查点回滚日志可能是带 `GitWorkspaceSnapshot` 的 checkpoint 工具写下的
      // （beforeFiles/afterFiles 非空）；这里不注入快照端口时，`restore` 必抛 NOT_CONFIGURED，
      // 日志永不删除 ⇒ 该会话此后每次 resume 都在开场失败（只能手工删日志）。
      ...(runtime.workspaceSnapshot !== undefined ? { snapshotter: runtime.workspaceSnapshot } : {}),
    });
    this.sessions = new AgentSessionRuntime(runtime.storage, runtime.events, this.autoCheckpoints);
    this.longHorizon = new LongHorizonCoordinator({
      workspaceRoot: this.sections.workspace.workspaceRoot,
      verificationRunner: runtime.verificationRunner,
    });
    this.delegationUsage =
      this.sections.security.delegationUsage ??
      AgentResultMapper.delegationUsageOf(this.sections.security.delegation);
    // M59 能力数据流防火墙：capflow.mode 配置且非 off 才构造（台账 + 策略一起）；
    // 策略文件（默认 defaults/capflow-policy.json 或 policyPath）不合 Schema 构造即抛
    // ——fail-closed 在启动期暴露，绝不静默回落宽松策略。
    // M100 污点跨委托传播：装配点（configFactory）单点构造的共享实例优先——树级台账
    // （父/子/孙同实例）= 父能力集对子可见、子 observe 感染整树；本处自建仅为旧装配
    // 路径（直接构造 Agent 且 config.capflow 配置）兜底，行为不变。
    // M106 继承指令信道：委托边显式携带（subagentRunner 装配时注入；与 assessor 装配
    // 路径无关），根会话恒 undefined = 洗白源不扩大。
    this.capflowInheritedTask = this.sections.security.capflowInheritedTask;
    const capflowMode = this.sections.security.capflow?.mode;
    if (this.sections.security.capflowAssessor !== undefined) {
      this.capflowAssessor = this.sections.security.capflowAssessor;
    } else if (capflowMode !== undefined && capflowMode !== 'off') {
      const ledger = new CapabilityLedger();
      this.capflowAssessor = new CapFlowPolicy(
        capflowMode,
        this.sections.security.capflow?.policyPath,
        ledger,
      );
    }
    // M117 配置孤儿清偿：interjection 段解析成唯一词表实例（缺省纯出厂词表，行为不变）；
    // 消费点 = classifyInterjection（宿主拿判定结果自决「并入 vs 新任务」，内核不自动改道）。
    this.interjectionLexicon = InterjectionLexicon.resolve(this.sections.tools.interjection);
    // R7 上帝类收口：回合收尾横切面（缓存读数/守卫、落盘反登记、进化闭环、失败留痕）
    // 收进独立协作者——Agent 只保留编排。
    this.finalizer = new AgentTurnFinalizer({
      runtime,
      longHorizon: this.longHorizon,
      sessions: this.sessions,
      steering: this.steering,
    });
  }

  /**
   * 取消在跑任务（V2）：模型在飞请求被中断（CancelledError 上抛），已产生事件仍经 finally 落盘。
   *
   * @param reason 取消原因，透传给取消令牌并随事件落盘（默认 'user'）。
   * @param sessionId 目标会话；**缺省时取消全部在跑会话**（CLI 单会话语义不变，服务端应显式传 threadId，
   *   否则并发回合下会误伤其它会话——2026-09-22 修）。
   * @returns 无返回值。
   */
  public cancelCurrentRun(
    reason: 'user' | 'timeout' | 'shutdown' | { readonly custom: string } = 'user',
    sessionId?: string,
  ): void {
    this.sessions.cancel(reason, sessionId);
  }

  /**
   * 当前在跑会话 id（观测/测试用；顺序为插入顺序）。
   * @returns 会话 id 数组
   */
  public runningSessionIds(): string[] {
    return this.sessions.ids();
  }

  /**
   * 已预留未登记的会话 id（review-r20 P2-4）：reserve→open 之间含 hydrate await（存档加载），
   * close 的 drain 双表轮询用——只看 running 表会漏掉「回合正在加载存档」的窗口。
   * @returns 预留中的会话 id 数组
   */
  public reservedSessionIds(): string[] {
    return this.sessions.reservedIds();
  }

  /**
   * 插话相关性判定（M117 配置孤儿清偿）：一条新消息与某会话当前话题是否相关。
   *
   * 词表 = 构造期从 `ResolvedConfig.interjection` 解析的唯一实例（出厂词表 + `attestkern.json`
   * 逐键覆盖）；话题上下文 = 该会话事件流的最近对话文本。宿主拿判定结果自决
   * 「并入当前任务（steering 入队） vs 新任务（另起会话）」——内核只提供判定能力，
   * 不在主循环里自动改道（编排语义属宿主，RESEARCH-S §4 诚实边界）。
   * @param sessionId 会话 id（取该会话事件流作话题上下文）。
   * @param text 新消息文本。
   * @returns 判定结果；会话无事件（无话题上下文）时 undefined。
   */
  public async classifyInterjection(sessionId: string, text: string): Promise<InterjectionDecision | undefined> {
    const events = await this.sessions.eventsOf(sessionId);
    if (events.length === 0) {
      return undefined;
    }
    return InterjectionClassifier.classify(
      text,
      InterjectionClassifier.contextOf(
        events,
        this.interjectionLexicon.contextMessages,
        this.interjectionLexicon,
      ),
      this.interjectionLexicon,
    );
  }

  /**
   * 会话开场固定动作（抽成方法以守住 `continueSession` 的函数体上限，语义不变）：
   *  1. 技能注入 + 可选长期记忆 primer（判重与理由见 `SessionInjector`）；
   *  2. 新会话写工作区标记 `session_meta`（供 UI 按项目收纳会话；resume/fork 已随历史带标记）。
   *
   * 注意 `session_meta` 只在**会话还没有元数据**时写：`observability/traceCollectingEventPort`
   * 把它当作「新会话首条事件」用来冲刷上一会话的 span ⇒ 已有 meta 的 resume/fork 再写会被
   * 误判为会话切换；而 resume 一个**空存档**（客户端自带 id 的新会话）仍需要 meta 才能按项目归类。
   * @param recorder 会话记录器（注入经其写为 system 事件）。
   * @param eventLog 事件日志（resume/fork 已 hydrate 历史，用于判重）。
   * @param prompt 本轮用户指令（技能匹配输入）。
   * @param sessionId 会话 ID。
   * @param mode 本会话形态（仅 `run` 需要写工作区标记）。
   * @returns 本会话生效的策略快照哈希（供 RunManifest 与审计链共用）。
   */
  private openSession(
    recorder: SessionRecorder,
    eventLog: AppendOnlyEventLog,
    prompt: string,
    sessionId: string,
    mode: 'run' | 'resume' | 'fork',
  ): string {
    this.injector.open(recorder, eventLog, prompt, sessionId);
    const { security, tools, workspace, model } = this.sections;
    const rbac = security.rbac;
    const policySnapshot = PolicySnapshotBuilder.build({
      approval: this.runtime.approvals.name,
      sandbox: this.runtime.sandbox.name,
      rbac: {
        enabled: rbac?.enabled === true,
        ...(rbac?.role !== undefined ? { role: rbac.role } : {}),
        ...(rbac?.roles !== undefined ? { roles: rbac.roles } : {}),
      },
      promptInjectionGuard: EnforcementModeResolver.modeOf(
        tools.promptInjectionGuard,
      ),
      provenanceGuard: this.flags.provenanceGuard,
      intentPolicy: ToolIntentPolicy.modeFromEnv(),
      selfVerify: tools.selfVerify?.enabled === true,
      memoryTrustedOnly: this.flags.trustedMemoryOnly,
      planMode: workspace.planMode === true,
      exposureMode: ToolExposurePlanner.modeFromEnv(),
      tools: tools.tools.list().map((tool) => tool.name),
    });
    const hasMeta = eventLog.all().some((event) => event.type === 'session_meta');
    if (mode === 'run' || !hasMeta) {
      // 归属标记**写归一值**：会话存档是全局的，归属只靠这个字符串；本机实测同一项目曾被写成
      // `D:\x` / `D:/x` / 跑测子目录三种拼写，导致侧栏按项目归类失准（2026-10-07 用户报）。
      // 同时记模型名：`mock` 会话必须能在列表/统计里被识别出来（本机 152 个会话里 144 个是 mock）。
      const manifest = RunManifestBuilder.build({
        workspace: WorkspaceIdentity.normalize(workspace.workspaceRoot),
        model: this.runtime.model.name,
        ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
        planMode: workspace.planMode === true,
        exposureMode: ToolExposurePlanner.modeFromEnv(),
        tools: tools.tools.list().map((tool) => tool.name),
        prompt,
        policySnapshotHash: policySnapshot.snapshotHash,
      });
      recorder.sessionMeta(
        WorkspaceIdentity.normalize(workspace.workspaceRoot),
        this.runtime.model.name,
        manifest,
      );
    }
    // P0 AAT：策略快照进审计链（执行前决策记录据此绑定；策略变化时每回合追加一条）。
    // 阶段3步骤3.2-b：审计链工厂由组合根注入；审计开启但缺工厂 fail-closed（ADR-006）。
    if (workspace.auditRecords === true) {
      const factory = this.runtime.auditRecorderFactory;
      if (factory === undefined) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, '审计记录已开启但未注入 auditRecorderFactory');
      }
      factory.fromSink(recorder).append({
        kind: 'policy_snapshot',
        at: new Date().toISOString(),
        snapshot: policySnapshot,
      });
    }
    return policySnapshot.snapshotHash;
  }

  /**
   * 复杂任务在用户消息前注入回合级规划要求（`ATTESTKERN_PLANNING_GUARD=0` 可关）。
   * @param prompt 本轮任务文本。
   * @param recorder 会话记录器。
   * @returns 无返回值。
   */
  private maybeRequirePlanning(prompt: string, recorder: SessionRecorder): void {
    if (!PlanningDirective.enabled(this.flags) || prompt.trim() === '') {
      return;
    }
    const complexity = TaskComplexityClassifier.assess(prompt, {}, this.flags);
    if (complexity.complex) {
      recorder.system(PlanningDirective.text(complexity));
    }
  }

  /**
   * 执行一次任务（新会话）。images/files 可选，随首条用户消息送入模型（#B1/#B5）。
   * @param prompt 用户任务文本，作为首条 user 事件进入事件流。
   * @param images 可选图片内容数组，随首条用户消息一并送入模型。
   * @param files 可选文件附件数组，随首条用户消息一并送入模型。
   * @param sessionId 可选会话 ID（缺省自动生成）；服务端用它把「运行中」状态绑到真实 id 上。
   * @returns 会话执行结果：sessionId、最终文本、步数与全部事件。
   */
  public async runTask(
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult> {
    return this.continueSession({ prompt, sessionId: sessionId ?? Id.id('sess'), images, files, explicit: sessionId !== undefined });
  }

  /**
   * 续跑历史会话：加载原会话历史事件后继续（同一 sessionId）。
   * @param sessionId 要续跑的既有会话 ID，历史事件由此加载。
   * @param prompt 本轮新增的用户指令；空串触发崩溃恢复语义（注入续跑引导）。
   * @param images 可选图片内容数组，随本轮用户消息送入模型。
   * @param files 可选文件附件数组，随本轮用户消息送入模型。
   * @returns 续跑后的会话结果：sessionId、最终文本、步数与含历史的全部事件。
   */
  public async resume(
    sessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    return this.continueSession({ sourceId: sessionId, prompt, sessionId, images, files });
  }

  /**
   * 恢复挂起回合（R1 一等 interrupt/resume）：按命令注入结论并继续同一回合。
   *
   * 与 `resume(sessionId, prompt)` 的分工：本方法消费最近一条 `turn_interrupted`
   * 登记的挂起项——命令校验（requestId 存在 / resumeToken 匹配 / **payloadDigest
   * 现场复核** / override 形状）与原子登记收进 `AgentResumeGate`；approve/deny/override
   * 由 `ResumeCommandResolver` 在回合开场**确定性落账**（deny 补失败结果、approve/override
   * 以新 callId 重构造 tool_call 走完整门禁链）。伪造、漂移或不完整命令 fail-closed
   * 抛 `RESUME_INVALID`。
   * @param sessionId 挂起会话 id。
   * @param commands 恢复命令列表（对最近挂起项逐条注入）。
   * @returns 续跑后的会话结果（挂起 tool_call 经注入结论闭环配对）。
   */
  public async resumeSuspended(
    sessionId: string,
    commands: readonly ResumeCommand[],
  ): Promise<AgentResult> {
    return this.sessions.withExecution(sessionId, async () => {
      const history = await this.eventsOf(sessionId);
      const resumes = await AgentResumeGate.admit(async () => history, sessionId, commands);
      this.sessions.checkReservation(sessionId);
      return AgentResumeGate.run(sessionId, resumes, () =>
        this.continueSession({ sourceId: sessionId, prompt: '', sessionId, resumes, history }));
    });
  }

  /**
   * 分叉会话：复制历史事件到新 sessionId，独立演进不影响原会话。
   * @param sourceSessionId 被分叉的源会话 ID，其历史事件被 hydrate 进新会话。
   * @param prompt 分叉后本轮的用户指令。
   * @param images 可选图片内容数组，随本轮用户消息送入模型。
   * @param files 可选文件附件数组，随本轮用户消息送入模型。
   * @returns 新会话的执行结果：新 sessionId、最终文本、步数与全部事件。
   */
  public async fork(
    sourceSessionId: string,
    prompt: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    return this.continueSession({ sourceId: sourceSessionId, prompt, sessionId: Id.id('sess'), images, files });
  }

  /**
   * 读取会话事件（只读消费者：容量面板 / trace 自省 / 变更面板 / 回退服务）。
   *
   * **不是零副作用**（2026-12-12 CR P2-1）：若该会话存在未完成的回滚日志，本方法会先完成
   * 恢复（restore 工作区文件 + 写回存档，幂等），否则会读到半截历史；恢复失败只告警并返回
   * 盘上事实。除此之外不改事件、不碰事件总线。
   *
   * ## 与 `replay` 的分工（2026-10-09 修，此前两者是同一个函数）
   *
   * `replay` 做两件事：① 读事件；② **把全部历史重新广播到事件总线**（供"客户端要重建视图"的
   * 路径）。而上面那几个消费者只想要 ① —— 它们此前却在调 `replay`，于是：
   *   · **读的是磁盘**（write-behind，回合头一两秒盘上为空）⇒ 容量面板在回合进行中显示全零；
   *   · **每调一次就把整段历史重播一遍**：容量面板在忙时每 2s 调一次 `context.usage`，
   *     实测每次调用都在 /events 上多出重播事件（正对照已证明 SSE 通路是活的）。
   *
   * 换成这个入口后，两个毛病一起消失：**在跑会话读内存事实源**（实时、无延迟），
   * 且**不碰事件总线**（不再自己给自己刷屏）。
   * @param sessionId 会话 ID。
   * @returns 事件数组（在跑会话取自内存；否则取存档；不存在的会话为空数组）。
   */
  public async eventsOf(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.sessions.eventsOf(sessionId);
  }

  /**
   * 回放会话：加载并广播全部历史事件。
   *
   * **只给"客户端要通过事件流重建视图"的路径用**（`sessions.loadThread` 对应的服务端入口、
   * CLI `--replay`）；只读查询请用 {@link eventsOf}——把只读查询接到这里，等于每次查询都把
   * 整段历史重播给所有客户端。
   * @param sessionId 要回放的会话 ID。
   * @returns 按原始顺序排列的全部历史事件（同时已逐条经事件总线广播）。
   */
  public async replay(sessionId: string): Promise<readonly SessionEvent[]> {
    const events = await this.eventsOf(sessionId);
    for (const event of events) {
      const sink = this.runtime.events;
      (sink.replay ?? sink.emit).call(sink, structuredClone(event));
    }
    return events;
  }

  /**
   * 在给定环境快照下建立每回合 env 隔离（阶段4-d-5）。
   * 组合根注入的宿主端口优先；直接构造 Agent 的测试夹具无 host 时回退 KernelEnv，
   * 保持既有 ALS 语义与零行为变更。
   */
  private withEnvSnapshot<T>(environment: NodeJS.ProcessEnv, execute: () => T): T {
    const port = this.envPort;
    return port !== undefined
      ? port.withSnapshot(environment, execute)
      : KernelEnv.withSnapshot(environment, execute);
  }

  /** 先预留再读取存档。挂起恢复沿用校验时预留的槽位和同一份历史。 */
  private async continueSession(input: {
    readonly sourceId?: string | undefined; readonly prompt: string; readonly sessionId: string;
    readonly images?: readonly ImageContent[] | undefined; readonly files?: readonly FileAttachment[] | undefined;
    readonly resumes?: readonly ResumeCommand[] | undefined;
    readonly history?: readonly SessionEvent[]; readonly explicit?: boolean;
  }): Promise<AgentResult> {
    const { sourceId, prompt, sessionId, images, files, resumes } = input;
    const mode: 'run' | 'resume' | 'fork' =
      sourceId === undefined ? 'run' : sessionId === sourceId ? 'resume' : 'fork';
    const run = () => this.withEnvSnapshot(this.environment, () => log.withTrace(Logger.nextTraceId(sessionId), async () => {
      log.info('session.start', { sessionId, mode, sourceId });
      const eventLog = new AppendOnlyEventLog();
      if (input.explicit && (await this.runtime.storage.load(sessionId)).length > 0) {
        throw new AttestError(ErrorCode.CONFLICT, '会话已存在，请使用 resume 续跑');
      }
      if (input.history) {
        eventLog.hydrate(input.history);
      } else if (sourceId !== undefined) {
        const history = await this.sessions.loadHistory(sourceId);
        // 2026-12-12 CR R4/p12-4：fork 必须**改标事件归属**。回滚日志的完整性校验要求
        // `event.sessionId === 本会话`（checkpointRollbackJournal.read）；旧实现把源会话事件
        // 原样 hydrate 进新会话，于是 fork 里做一次 rollback 写下的日志必然含「其他会话事件」
        // ⇒ 若这次回滚被中断（正该由日志兜底的场景），recover() 直接抛 STORAGE_CORRUPT，
        // 日志永不删除、恢复永久不可能。改标后 fork 的存档与日志同属目标会话。
        eventLog.hydrate(
          mode === 'fork'
            ? history.map((event) => ({ ...event, sessionId }))
            : history,
        );
      }
      this.sessions.checkReservation(sessionId);
      const persistedEventCount = mode === 'resume' ? eventLog.size() : 0;
      const recorder = new SessionRecorder(
        eventLog,
        this.runtime.events,
        sessionId,
        this.runtime.retrieval,
      );
      // 效果日志：崩溃恢复对账（一次接入缺省开；Agent 直构默认关）。
      const effectJournal =
        this.sections.security.effectJournal === true
          ? EffectJournal.open(
              EffectJournal.pathFor(this.sections.workspace.workspaceRoot, sessionId),
            )
          : undefined;
      // 阶段3.2-c：台账从注入工厂开启（AAT §6.4；缺工厂即 fail-closed，不静默跳过单次授权）。
      const ledgerFactory = this.runtime.authorizationLedgerFactory;
      if (this.sections.workspace.auditRecords === true && ledgerFactory === undefined) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, '审计记录已开启但未注入 authorizationLedgerFactory');
      }
      const authorizationLedger = ledgerFactory?.open(this.sections.workspace.workspaceRoot, sessionId);
      // 开场依赖（技能/规划/长时程）：以箭头回调注入，避免把 Agent 的私有方法暴露给 setup。
      // `openSession` 的返回值为本会话策略快照哈希：开场同步执行，随后注入 StepRunner 供审计链使用。
      let policySnapshotHash = '';
      const effectivePrompt = await AgentTurnSetup.beginTurn(
        {
          openSession: (rec, log, text, id, turnMode) => {
            policySnapshotHash = this.openSession(rec, log, text, id, turnMode);
          },
          requirePlanning: (text, rec) => this.maybeRequirePlanning(text, rec),
          beginLongHorizon: (text, rec, id) => this.longHorizon.begin(text, rec, id),
          resolveInterrupted: (call) => effectJournal?.explain(call.callId),
          approvals: this.runtime.approvals,
        },
        { mode, prompt, sessionId, eventLog, recorder, images, files, resumes },
      );
      const effort = AgentTurnSetup.executorReasoningEffort(
        this.sections.model.reasoning,
        effectivePrompt,
      );
      // V2：会话级取消令牌（贯穿模型请求 fetch）+ 增量持久化器（write-behind）+ 回卷回调，按 sessionId 登记。
      // 回合主体（open → run → finalize → 进化闭环 → 收尾保存）收进 runSessionTurn，
      // 让本方法只保留「开场 → 跑回合 → 结果面」三段，避免单方法越过行数预算。
      const finished = await this.runSessionTurn({
        sessionId,
        recorder,
        eventLog,
        effort,
        policySnapshotHash,
        ...(effectJournal !== undefined ? { effectJournal } : {}),
        ...(authorizationLedger !== undefined ? { authorizationLedger } : {}),
      }, persistedEventCount);
      const outcome = finished.outcome;
      const persistenceError = finished.persistenceError;
      log.info('session.end', {
        sessionId,
        steps: outcome.steps,
        hasText: outcome.finalText !== undefined,
      });
      // 2026-11-11 审计 P2：`persisted` 的口径 = **最终数据是否完整落盘**。finish 的
      // flush 与收尾全量保存的结果（persistenceError）已是权威结论——回合中 write-behind
      // 的一次失败若被收尾保存恢复，数据是完整的，不得再用 persister 的历史失败标记
      // 误报 persisted:false（mid-turn 失败可见性由 persist.failed 告警承担）。
      const persistenceFailure = persistenceError;
      return AgentResultMapper.resultOf(sessionId, outcome, eventLog.all(), {
        persisted: persistenceFailure === undefined,
        ...(persistenceFailure === undefined ? {} : { error: persistenceFailure }),
      });
    }));
    return input.history ? run() : this.sessions.withExecution(sessionId, run);
  }

  /**
   * 回合主体：open → build → run → finalize → 进化闭环 → 收尾保存。
   *
   * 从 `continueSession` 抽出（2026-11-14 上帝类收口：单方法行数回到预算内）。
   * 行为逐字保留——尤其是 2026-11-10 审计的「open 与 build 都进 try、finally 统一 finish」
   * 与「evolution 之后再按事件增量决定是否回写」两条。
   * @param input 会话/记录器/回合参数与可选副作用日志。
   * @returns 回合产出与最终落盘结论。
   */
  private async runSessionTurn(
    input: SessionTurnInput, persistedEventCount: number,
  ): Promise<SessionTurnFinish> {
    let outcome: TurnOutcome | undefined;
    let persistedAt = 0;
    /** 本回合最后一次落盘失败原因（P1-19：fail-soft 不得静默）。 */
    let persistenceError: string | undefined;
    /**
     * 2026-11-10 审计：`open()` 会登记三处进程级资源（liveEventSources / rewind / running），
     * 而 `buildTurnRunner` 可能调用**注入端口**（`completionGateFactory` 等）抛错。旧实现把
     * open + build 放在 try 之外 ⇒ 抛错时三处登记永不注销：会话在本进程内永久「已有回合在跑」
     * （再也不能 resume），且 `liveEventSources` 的闭包钉住整份事件数组。现在两者都进 try，
     * finally 统一走 `sessions.finish` 收尾（open 自身也已做成事务式，见 `AgentSessionRuntime`）。
     */
    let opened: ReturnType<AgentSessionRuntime['open']> | undefined;
    // M88 逐步入账：回合失败（catch）也要冲账已完成步骤的读数——runner 声明提到 try 外。
    let runner: TurnRunner | undefined;
    /** 本回合所属会话聚合（回合计数/关闭状态；收尾在 finally 结束回合）。 */
    let session: Session | undefined;
    try {
      session = this.sessionStates.sessionOf(input.sessionId);
      opened = this.sessions.open(input.sessionId, input.recorder, input.eventLog, session, persistedEventCount);
      // 信息保全：本回合的历史文档不参与检索索引淘汰（会话结束才释放）。
      this.runtime.retrieval.retainSession?.(input.sessionId);
      session.beginTurn();
      const sessionState = session.state;
      runner = this.buildTurnRunner(
        input.recorder,
        opened.entry.cancel,
        opened.entry.persister,
        input.effort,
        input.policySnapshotHash,
        input.effectJournal,
        input.authorizationLedger,
        sessionState,
      );
      opened.bindRunner(runner);
      outcome = await runner.run({
        sessionId: input.sessionId,
        workspaceRoot: this.sections.workspace.workspaceRoot,
        // 2026-11-12 审计 P1：回合级取消断言此前是死代码——context.signal 从未被接线，
        // signal 忽略型（本地/mock）模型的回合在 Stop 后照常产出「完成」结果。
        // 现在把会话令牌的 AbortSignal 传入回合上下文，回合起点/步边界的 assertNotAborted 生效。
        signal: opened.entry.cancel.toAbortSignal(),
        ...(this.sections.security.delegation !== undefined
          ? { delegation: this.sections.security.delegation }
          : {}),
        ...(this.sections.security.delegationSigner !== undefined
          ? { delegationSigner: this.sections.security.delegationSigner }
          : {}),
        ...(this.delegationUsage !== undefined
          ? { delegationUsage: this.delegationUsage }
          : {}),
        ...(this.sections.security.delegationTrust !== undefined
          ? { delegationTrust: this.sections.security.delegationTrust }
          : {}),
        ...(this.sections.security.delegationRevocations !== undefined
          ? { delegationRevocations: this.sections.security.delegationRevocations }
          : {}),
      });
      // M64/M65/M88：读数入账 + 缓存守卫判定收进回合收尾协作者。
      // M88 逐步入账：本回合**全部**请求的读数进 Σ（旧口径只记最后一步）。
      this.finalizer.recordCacheReadouts(runner.readoutsOfTurn);
      // M94：回合级工具结果预算读数入账（spill/trim/snip 统一账目）。
      this.finalizer.recordBudgetReadout(runner.budgetReadoutOfTurn);
      // P1 进化闭环（可选）：在单飞锁仍持有、finalize 之前跑——产物随同一次收尾落盘，
      // 收尾阶段不再有「锁已释放但还在写盘」的窗口。
      await this.finalizer.runEvolutionIfEnabled(input.sessionId);
    } catch (error) {
      // 回合失败必须留痕（语义见 AgentTurnFinalizer.noteTurnFailure）；异常本身仍按原语义向上抛。
      // open 之前的失败没有取消令牌，也就没有「回合」可留痕。
      if (opened !== undefined) {
        AgentTurnFinalizer.noteTurnFailure(input.sessionId, input.recorder, opened.entry.cancel, error);
      }
      // M88 逐步入账：失败回合已完成步骤的读数同样冲账（观测面不做成功偏采样）。
      if (runner !== undefined) {
        this.finalizer.recordCacheReadouts(runner.readoutsOfTurn);
        this.finalizer.recordBudgetReadout(runner.budgetReadoutOfTurn);
      }
      throw error;
    } finally {
      session?.endTurn();
      // 回合收尾横切面（落盘反登记 / 长时程进度 / 插话释放 / 检索保全释放 / 读数入账）
      // 收进 AgentTurnFinalizer——此处只保留结果面（persistedAt / persistenceError）。
      const finishResult = await this.finalizer.finalize({
        sessionId: input.sessionId,
        recorder: input.recorder,
        eventLog: input.eventLog,
        opened,
      });
      if (finishResult !== undefined) {
        persistedAt = finishResult.persistedAt;
        persistenceError = finishResult.error;
      }
    }
    // 仅当收尾阶段（spark 等）又产生了新事件时才回写，避免长会话重复全量落盘。
    // 当前收尾链（longHorizon → sessions.finish）之后不再产生事件；这段是留给未来
    // 收尾异步产出的竞态兜底窗口，正常路径恒不进入。
    /* v8 ignore next 3 */
    if (persistenceError === undefined && input.eventLog.size() !== persistedAt) {
      persistenceError = await this.sessions.save(input.sessionId, input.eventLog.all(), persistedAt);
    }
    // runner.run 正常返回必有 outcome；异常路径已在上方重抛（try/catch 已收口）。
    return { outcome: outcome!, persistenceError };
  }

  /**
   * 构建回合执行器（V2：注入取消信号 + 失控检测 + 增量持久化）。
   * @param recorder 会话记录器，回合内全部事件经其写入事件流并广播。
   * @param cancel 会话级取消令牌，其 AbortSignal 贯穿模型请求 fetch。
   * @param persister 增量持久化器（write-behind）。
   * @param reasoningEffort 本回合推理强度。
   * @param policySnapshotHash 本会话策略快照哈希（审计决策记录绑定用）。
   * @param effectJournal 效果日志（崩溃恢复对账；未启用时 undefined）。
   * @param authorizationLedger 单次授权台账（AAT §6.4；未启用时 undefined）。
   * @param sessionState 会话级跨回合状态（前缀计量 / 工具稳定集）。
   * @returns 装配好的 TurnRunner，负责驱动 step 循环直到任务完成或熔断。
   */
  private buildTurnRunner(
    recorder: SessionRecorder,
    cancel: CancellationToken,
    persister: EventPersister,
    reasoningEffort: ReasoningEffort | undefined,
    policySnapshotHash: string,
    effectJournal: EffectJournal | undefined,
    authorizationLedger: AuthorizationLedgerPort | undefined,
    sessionState: SessionScopedState,
  ): TurnRunner {
    return AgentStepAssembler.assemble(
      {
        runtime: this.runtime,
        capflowAssessor: this.capflowAssessor,
        capflowInheritedTask: this.capflowInheritedTask,
        calibration: this.calibration,
        calibrationUnitsJournal: this.calibrationUnitsJournal,
        repoMapEnabled: this.flags.repoMapEnabled,
        reviewBlock: this.flags.reviewBlock,
        autoCheckpoints: this.autoCheckpoints,
        longHorizon: this.longHorizon,
        steering: this.steering,
      },
      {
        recorder,
        cancel,
        persister,
        reasoningEffort,
        policySnapshotHash,
        effectJournal,
        authorizationLedger,
        sessionState,
      },
    );
  }
}

