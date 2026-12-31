import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { InterruptedToolCalls } from './interruptedToolCalls.ts';
import { SessionView } from '../../contracts/ports/runtime/agent/sessionView.ts';
import { HistoryBranch } from '../../foundation/historyBranch.ts';
import type { ForkPoint } from '../../contracts/ports/runtime/agent/forkPoint.ts';
import type { FileAttachment, ImageContent } from '../../contracts/ports/model/model.ts';
import type { DelegationUsage } from '../../contracts/ports/runtime/delegation/delegationUsage.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';

import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { TaskInput } from '../../contracts/ports/runtime/agent/taskInput.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { HostEnv } from '../../contracts/ports/host/hostEnv.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { ConfigView } from '../../contracts/ports/config/configSections/configView.ts';
import { TokenEstimatorCalibrator } from '../../foundation/tokenEstimatorCalibrator.ts';
import { EnforcementModeResolver } from './turn/enforcementModeResolver.ts';
import type { SessionTurnInput } from "./agent/sessionTurnInput.ts";
import { AgentSessionRuntime } from './agentSessionRuntime.ts';
import type { AgentStepAssemblerDeps } from './agentStepAssembler/agentStepAssemblerDeps.ts';
import type { AgentBindings } from './agent/agentBindings.ts';
import { AgentTurnFinalizer } from './agentTurnFinalizer.ts';
import { AgentTurnSetup } from './agentTurnSetup.ts';
import { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import { AgentResultMapper } from './agent/agentResultMapper.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import {
PlanningDirective,
TaskComplexityClassifier,
} from './planning/taskComplexityClassifier.ts';
import { RunManifestBuilder } from './runManifestBuilder.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import type { Session } from './session/session.ts';
import { SessionFork } from './session/sessionFork.ts';
import { SessionStateStore } from './session/sessionStateStore.ts';
import { EventFactory } from './eventFactory.ts';
import { SessionRecorder } from './sessionRecorder.ts';
import { InterjectionClassifier, type InterjectionDecision } from './steering/interjectionClassifier.ts';
import { InterjectionLexicon } from './steering/interjectionLexicon.ts';
import { SteeringQueue } from './steering/steeringQueue.ts';
import type { TurnOutcome, TurnRunner } from './turnRunner.ts';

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
  /** 环境作用域端口（阶段4-d-5）：组合根注入，run 期间经它建立每回合 env 隔离；缺省不隔离。 */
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
  private readonly sessionStates: SessionStateStore;
  /** 回合中 steering 队列（A8）：只入队，TurnRunner 在步边界消费。 */
  public readonly steering = new SteeringQueue();
  /** 跨回合复用的装配依赖。会话状态、取消信号和持久化器在 open 后绑定。 */
  private readonly stepAssembly: AgentStepAssemblerDeps;
  /** 委托调用预算（每个 Agent 一份；无 token 时 undefined）。 */
  private readonly delegationUsage: DelegationUsage | undefined;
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
    private readonly bindings: AgentBindings,
  ) {
    // 阶段 1 / M1：运维旋钮取组合根注入的启动期快照；缺注入按确定性空表解析（全默认口径）。
    this.flags = RuntimeFlags.resolve(runtime.flags);
    // 阶段2步骤4子项3：环境快照由组合根冻结注入；core 不再自行 KernelEnv.current() 冻结。
    // 阶段4-d-5-c（最终批）：env 读取只走宿主端口（runtime.host.env）/ envSnapshot 注入；
    // 直接构造 Agent 且无宿主的夹具按确定性空表（全默认口径），core 不再读进程 env。
    this.envPort = runtime.host?.env;
    this.environment = bindings.environment;
    const autoCheckpoints = bindings.checkpoints;
    this.sessions = new AgentSessionRuntime(runtime.storage, runtime.events, autoCheckpoints, undefined, bindings.log,
      events => RunManifestBuilder.assertOrganization(events, this.sections.security.authZenEvaluator?.organization));
    this.sessionStates = new SessionStateStore(SessionStateStore.MAX_SESSIONS, (id) => this.sessions.has(id), bindings.log);
    this.delegationUsage =
      this.sections.security.delegationUsage ??
      AgentResultMapper.delegationUsageOf(this.sections.security.delegation);
    this.stepAssembly = {
      runtime,
      autoCheckpoints,
      calibration: new TokenEstimatorCalibrator(),
      calibrationUnitsJournal: runtime.calibrationUnitsJournal,
      capflowAssessor: this.sections.security.capflowAssessor,
      capflowInheritedTask: this.sections.security.capflowInheritedTask,
      repoMapEnabled: this.flags.repoMapEnabled,
      reviewBlock: this.flags.reviewBlock,
      longHorizon: this.bindings.longHorizon,
      steering: this.steering,
    };
    // M117 配置孤儿清偿：interjection 段解析成唯一词表实例（缺省纯出厂词表，行为不变）；
    // 消费点 = classifyInterjection（宿主拿判定结果自决「并入 vs 新任务」，内核不自动改道）。
    this.interjectionLexicon = InterjectionLexicon.resolve(this.sections.tools.interjection);
    // R7 上帝类收口：回合收尾横切面（缓存读数/守卫、落盘反登记、进化闭环、失败留痕）
    // 收进独立协作者——Agent 只保留编排。
    this.finalizer = new AgentTurnFinalizer({
      diagnostics: bindings.log,
      runtime,
      longHorizon: this.bindings.longHorizon,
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

  /** 补报与回合共用存储租约。已登记的挂起项只允许通过认证恢复处理。 */
  public async reconcileEffect(sessionId: string, callId: string, settle: () => void): Promise<void> {
    await this.sessions.withExecution(sessionId, async () => {
      const history = await this.sessions.loadHistory(sessionId);
      this.sessions.checkReservation(sessionId);
      if (InterruptedToolCalls.suspendedRequestsOf(history).some(item => item.requestId === callId)) {
        throw new AttestError(ErrorCode.CONFLICT, '挂起调用须经 resumeSuspended 裁决');
      }
      settle();
    });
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
    const { security, tools, workspace, model } = this.sections;
    security.authZenEvaluator?.assertCurrent?.();
    RunManifestBuilder.assertOrganization(eventLog.all(), security.authZenEvaluator?.organization);
    this.bindings.injector.open(recorder, eventLog, prompt, sessionId);
    const rbac = security.rbac;
    const builder = this.runtime.policySnapshotBuilder;
    if (builder === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '策略快照构建端口未注入');
    }
    const policySnapshot = builder.build({
      origin: security.authZenEvaluator?.organization ?? { source: 'local' },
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
      intentPolicy: this.runtime.intentPolicyMode ?? 'shadow',
      selfVerify: tools.selfVerify?.enabled === true,
      memoryTrustedOnly: this.flags.trustedMemoryOnly,
      planMode: workspace.planMode === true,
      exposureMode: this.flags.toolExposureMode,
      tools: tools.tools.list().map((tool) => tool.name),
    });
    const history = eventLog.all();
    const previous = mode === 'run' ? undefined : RunManifestBuilder.previousPolicy(history);
    const hasMeta = history.some((event) => event.type === 'session_meta');
    if (mode === 'run' || !hasMeta) {
      // 归属标记**写归一值**：会话存档是全局的，归属只靠这个字符串；本机实测同一项目曾被写成
      // `D:\x` / `D:/x` / 跑测子目录三种拼写，导致侧栏按项目归类失准（2026-10-07 用户报）。
      // 同时记模型名：`mock` 会话必须能在列表/统计里被识别出来（本机 152 个会话里 144 个是 mock）。
      const manifest = RunManifestBuilder.build({
        workspace: this.bindings.workspace,
        model: this.runtime.model.name,
        ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
        planMode: workspace.planMode === true,
        exposureMode: this.flags.toolExposureMode,
        tools: tools.tools.list().map((tool) => tool.name),
        prompt,
        policySnapshotHash: policySnapshot.snapshotHash,
      });
      recorder.sessionMeta(
        this.bindings.workspace,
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
    if (previous !== undefined && previous !== policySnapshot.snapshotHash) {
      this.bindings.log.info('config.policy.updated', { source: mode, previous, current: policySnapshot.snapshotHash });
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
    prompt: string | TaskInput,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    sessionId?: string,
  ): Promise<AgentResult> {
    if (sessionId?.startsWith(HistoryBranch.PREFIX)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '历史分支标识只能通过分叉创建');
    }
    const task: TaskInput = typeof prompt === 'string' ? { prompt, images, files } : prompt;
    return this.continueSession({
      prompt: task.prompt, images: task.images, files: task.files, signal: task.signal,
      sessionId: sessionId ?? this.bindings.ids.next('sess'), explicit: sessionId !== undefined,
    });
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
    prompt: string | TaskInput,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    const task: TaskInput = typeof prompt === 'string' ? { prompt, images, files } : prompt;
    return this.continueSession({
      sourceId: sessionId, sessionId, requireExisting: typeof prompt !== 'string',
      prompt: task.prompt, images: task.images, files: task.files, signal: task.signal,
    });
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
      const history = await this.sessions.loadHistory(sessionId);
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
    const sessionId = sourceSessionId.startsWith(HistoryBranch.PREFIX)
      ? HistoryBranch.PREFIX + this.bindings.ids.next() : this.bindings.ids.next('sess');
    return this.continueSession({ sourceId: sourceSessionId, prompt, sessionId, images, files });
  }

  public forkPoints(sourceSessionId: string) {
    return this.sessions.forkPoints(sourceSessionId);
  }

  public forkAt(sourceSessionId: string, point: ForkPoint, revision?: string) {
    const evaluator = this.sections.security.authZenEvaluator;
    evaluator?.assertCurrent?.();
    return this.sessions.forkAt(sourceSessionId, point, {
      sessionId: HistoryBranch.PREFIX + this.bindings.ids.next(), eventId: this.bindings.ids.next(),
      timestamp: new Date().toISOString(), ...(revision && { revision }),
      ...(evaluator?.organization && { organization: evaluator.organization }),
    });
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

  /** 读取公开会话视图，既不派发工具也不向其他订阅者重放。 */
  public async sessionView(sessionId: string): Promise<SessionView> {
    const { events, ...status } = await this.sessions.readView(sessionId, () => this.bindings.openEffects(sessionId).pending(sessionId));
    return new SessionView(sessionId, structuredClone(events), status);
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
      (sink.replay ?? sink.emit).call(sink, structuredClone(SessionView.visible(event)));
    }
    return events;
  }

  /**
   * 在给定环境快照下建立每回合 env 隔离（阶段4-d-5）。
   * 组合根注入的宿主端口优先；无宿主的直接构造夹具（阶段4-d-5-c 起）不做 ALS 隔离——
   * 其环境快照本就是确定性空表，直接执行保持零行为。
   */
  private withEnvSnapshot<T>(environment: NodeJS.ProcessEnv, execute: () => T): T {
    const port = this.envPort;
    return port !== undefined ? port.withSnapshot(environment, execute) : execute();
  }

  /** 先预留再读取存档。挂起恢复沿用校验时预留的槽位和同一份历史。 */
  private async continueSession(input: TaskInput & {
    readonly sourceId?: string | undefined; readonly sessionId: string; readonly requireExisting?: boolean;
    readonly resumes?: readonly ResumeCommand[] | undefined;
    readonly history?: readonly SessionEvent[]; readonly explicit?: boolean;
  }): Promise<AgentResult> {
    const { sourceId, prompt, sessionId, images, files, resumes } = input;
    const mode: 'run' | 'resume' | 'fork' =
      sourceId === undefined ? 'run' : sessionId === sourceId ? 'resume' : 'fork';
    const run = () => this.withEnvSnapshot(this.environment, () => this.bindings.log.withTrace(this.bindings.log.nextTraceId(sessionId), async () => {
      this.bindings.log.info('session.start', { sessionId, mode, sourceId });
      const eventLog = new AppendOnlyEventLog();
      if (input.explicit && (await this.runtime.storage.load(sessionId)).length > 0) {
        throw new AttestError(ErrorCode.CONFLICT, '会话已存在，请使用 resume 续跑');
      }
      if (input.history) {
        eventLog.hydrate(input.history);
      } else if (sourceId !== undefined) {
        const history = await this.sessions.loadHistory(sourceId);
        if (input.requireExisting && history.length === 0) {
          throw new AttestError(ErrorCode.NOT_FOUND, '会话不存在，请先使用 runTask 创建任务');
        }
        // 2026-12-12 CR R4/p12-4：fork 必须**改标事件归属**。回滚日志的完整性校验要求
        // `event.sessionId === 本会话`（checkpointRollbackJournal.read）；旧实现把源会话事件
        // 原样 hydrate 进新会话，于是 fork 里做一次 rollback 写下的日志必然含「其他会话事件」
        // ⇒ 若这次回滚被中断（正该由日志兜底的场景），recover() 直接抛 STORAGE_CORRUPT，
        // 日志永不删除、恢复永久不可能。改标后 fork 的存档与日志同属目标会话。
        eventLog.hydrate(mode === 'fork' ? SessionFork.forExecution(history, sourceId, sessionId) : history);
      }
      this.sessions.checkReservation(sessionId);
      let persistedEventCount = mode === 'resume' ? eventLog.size() : 0;
      const recorder = new SessionRecorder(
        eventLog,
        this.runtime.events,
        sessionId,
        new EventFactory(this.bindings.ids),
        this.bindings.log,
        this.runtime.retrieval,
      );
      // 效果日志：崩溃恢复对账（一次接入缺省开；Agent 直构默认关）。
      const effectJournal =
        this.sections.security.effectJournal === true
          ? this.bindings.openEffects(sessionId)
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
            if (resumes) AgentResumeGate.assertPolicy(log.all(), resumes, {
              hash: policySnapshotHash, managed: Boolean(this.sections.security.authZenEvaluator?.organization),
            });
          },
          requirePlanning: (text, rec) => this.maybeRequirePlanning(text, rec),
          beginLongHorizon: (text, rec, id) => this.bindings.longHorizon.begin(text, rec, id),
          resolveInterrupted: (call) => effectJournal?.explain(call.callId),
          closeSuspended: (callId, successor) => effectJournal?.closeSuspended(sessionId, callId, successor),
          approvals: this.runtime.approvals,
        },
        { mode, prompt, sessionId, eventLog, recorder, images, files, resumes },
      );
      const effort = AgentTurnSetup.executorReasoningEffort(
        this.sections.model.reasoning,
        effectivePrompt,
        this.environment,
      );
      if (mode === 'fork' && sessionId.startsWith(HistoryBranch.PREFIX)) {
        // 从历史分支继续执行时，首次工具派发前就必须能读到预算来源。
        this.sessions.checkReservation(sessionId);
        const storage = this.runtime.storage;
        if (!storage.atomicAppend || !storage.append) throw new AttestError(ErrorCode.NOT_CONFIGURED, '历史分叉要求原子追加能力');
        await storage.append(sessionId, eventLog.all(), 0);
        persistedEventCount = eventLog.size();
      }
      // 开场信息就绪。登记、装配、执行和收尾共用一个资源生命周期。
      const finished = await this.runSessionTurn({
        sessionId,
        eventLog,
        turn: { recorder, reasoningEffort: effort, policySnapshotHash, effectJournal, authorizationLedger },
      }, persistedEventCount);
      const outcome = finished.outcome;
      const persistenceError = finished.persistenceError;
      this.bindings.log.info('session.end', {
        sessionId,
        steps: outcome.steps,
        hasText: outcome.finalText !== undefined,
      });
      // 2026-11-11 审计 P2：`persisted` 的口径 = **最终数据是否完整落盘**。finish 的
      // flush 与收尾全量保存的结果（persistenceError）已是权威结论——回合中 write-behind
      // 的一次失败若被收尾保存恢复，数据是完整的，不得再用 persister 的历史失败标记
      // 误报 persisted:false（mid-turn 失败可见性由 persist.failed 告警承担）。
      const persistenceFailure = persistenceError;
      const pendingEffects = effectJournal?.pending(sessionId);
      const result = AgentResultMapper.resultOf(sessionId, outcome, eventLog.all(), {
        persisted: persistenceFailure === undefined,
        ...(persistenceFailure === undefined ? {} : { error: persistenceFailure }),
      });
      return pendingEffects?.length ? { ...result, pendingEffects } : result;
    }));
    return input.history ? run() : this.sessions.withExecution(sessionId, run, input.signal);
  }

  /**
   * 在会话登记期间装配执行器，记录读数并完成进化回写，最后统一落盘和释放资源。
   * @param input 会话、事件日志和开场时确定的回合输入。
   * @param persistedEventCount 恢复时已经持久化的事件数。
   * @returns 回合产出与最终落盘结论。
   */
  private async runSessionTurn(
    input: SessionTurnInput, persistedEventCount: number,
  ): Promise<SessionTurnFinish> {
    const { sessionId, eventLog, turn } = input;
    const { recorder } = turn;
    let outcome: TurnOutcome | undefined;
    let failure: { readonly cause: unknown } | undefined;
    let persistedAt = 0;
    let persistenceError: string | undefined;
    let opened: ReturnType<AgentSessionRuntime['open']> | undefined;
    let runner: TurnRunner | undefined;
    let session: Session | undefined;
    try {
      // 装配可能调用会抛错的完成闸门工厂，必须与登记、索引保全共用清理出口。
      session = this.sessionStates.sessionOf(sessionId);
      opened = this.sessions.open(sessionId, recorder, eventLog, session, persistedEventCount);
      this.runtime.retrieval.retainSession?.(sessionId);
      session.beginTurn();
      const signal = opened.entry.cancel.toAbortSignal();
      this.steering.begin(sessionId, this.bindings.ids.next('turn'), signal);
      runner = this.bindings.assemble(this.stepAssembly, {
        ...turn, signal, persister: opened.entry.persister, sessionState: session.state,
      });
      opened.bindRunner(runner);
      outcome = await runner.run(this.toolContext(sessionId, signal));
      this.recordTurnReadouts(runner);
      // 在单飞锁释放前执行，产物随本回合一起落盘。
      await this.finalizer.runEvolutionIfEnabled(sessionId, { turnId: recorder.verificationTurnId, signal });
    } catch (error) {
      if (opened !== undefined) {
        AgentTurnFinalizer.noteTurnFailure(sessionId, recorder, opened.entry.cancel, error);
      }
      // 执行失败也要记已完成步骤的用量。正常返回后若计量端口自身抛错，不能再交付一次。
      if (runner !== undefined && outcome === undefined) this.recordTurnReadouts(runner);
      if (!opened || !this.bindings.turnFailure) throw error;
      failure = { cause: error };
    } finally {
      session?.endTurn();
      const finish = await this.finalizer.finalize({ sessionId, recorder, eventLog, opened });
      if (finish !== undefined) {
        persistedAt = finish.persistedAt;
        persistenceError = finish.error;
      }
    }
    // 仅当收尾阶段（spark 等）又产生了新事件时才回写，避免长会话重复全量落盘。
    // 当前收尾链（longHorizon → sessions.finish）之后不再产生事件；这段是留给未来
    // 收尾异步产出的竞态兜底窗口，正常路径恒不进入。
    /* v8 ignore next 3 */
    if (persistenceError === undefined && input.eventLog.size() !== persistedAt) {
      persistenceError = await this.sessions.save(input.sessionId, input.eventLog.all(), persistedAt);
    }
    if (failure && this.bindings.turnFailure) {
      const pendingEffects = turn.effectJournal?.pending(sessionId);
      const progress = runner?.interruptedProgress;
      const saved = {
        persisted: persistenceError === undefined,
        ...(persistenceError !== undefined && { persistenceError }),
      };
      const partial = outcome ? AgentResultMapper.resultOf(sessionId, outcome, eventLog.all(), {
        persisted: saved.persisted, ...(persistenceError !== undefined && { error: persistenceError }),
      }) : {
        ...saved, sessionId, events: eventLog.all(), steps: progress?.steps ?? 0, usageTokens: progress?.usageTokens,
      };
      throw this.bindings.turnFailure(failure.cause, pendingEffects?.length ? { ...partial, pendingEffects } : partial);
    }
    if (!outcome) throw new AttestError(ErrorCode.INTERNAL_ERROR, '回合没有返回结果');
    return { outcome, persistenceError };
  }

  private recordTurnReadouts(runner: TurnRunner): void {
    this.finalizer.recordCacheReadouts(runner.readoutsOfTurn);
    this.finalizer.recordBudgetReadout(runner.budgetReadoutOfTurn);
  }

  private toolContext(sessionId: string, signal: AbortSignal): ToolContext {
    const { workspace, security } = this.sections;
    return {
      sessionId,
      workspaceRoot: workspace.workspaceRoot,
      signal,
      delegation: security.delegation,
      delegationSigner: security.delegationSigner,
      delegationUsage: this.delegationUsage,
      delegationTrust: security.delegationTrust,
      delegationRevocations: security.delegationRevocations,
    };
  }
}

