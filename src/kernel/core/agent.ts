import { ErrorMessage } from '../util/errorMessage.ts';
import type { DelegationUsage } from '../../contracts/ports/runtime/delegation.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ImageContent, FileAttachment } from '../../contracts/ports/model/model.ts';

import type { EvolutionController, PromotionVerdict } from '../../contracts/ports/runtime/evolution.ts';
import { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import { SessionRecorder } from './sessionRecorder.ts';
import { RunManifestBuilder } from './runManifestBuilder.ts';
import { ToolExposurePlanner } from './toolExposurePlanner.ts';
import { SessionInjector } from './sessionInjector.ts';
import { AgentSessionRuntime } from './agentSessionRuntime.ts';
import { SteeringQueue } from './steering/steeringQueue.ts';
import { StepRunner } from './stepRunner.ts';
import { TurnRunner } from './turnRunner.ts';
import type { TurnOutcome } from './turnRunner.ts';
import { CheckpointManager } from './checkpointManager.ts';
import type { CheckpointManagerPort } from '../../contracts/ports/runtime/checkpointManager.ts';
import { AgentTurnSetup } from './agentTurnSetup.ts';
import { LongHorizonCoordinator } from './longHorizonCoordinator.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
import { EnforcementModeResolver } from '../security/enforcementModeResolver.ts';
import { ToolIntentPolicy } from '../security/toolIntentPolicy.ts';
import { AuditRecorder } from '../receipts/auditRecorder.ts';
import { EffectJournal } from './effectJournal.ts';
import { AuthorizationLedger } from '../receipts/authorizationLedger.ts';
import type { CompletionGate } from '../../contracts/ports/runtime/completionGate.ts';
import { AgentLimits } from './agentLimits.ts';
import type { AgentPort, AgentResult } from '../../contracts/ports/runtime/agent.ts';
import { TokenEstimatorCalibrator } from '../context/tokenEstimatorCalibrator.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import type { ReasoningEffort } from '../util/reasoningBudget.ts';
import { AgentCompactor } from './agentCompactor.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { SkillRegistry } from '../skill/skillRegistry.ts';
import { LoopGuard } from './loop/loopGuard.ts';
import { TurnCostEnvelope } from './loop/turnCostEnvelope.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow.ts';
import { CapabilityLedger } from '../security/capabilityLedger.ts';
import { CapFlowPolicy } from '../security/capflowPolicy.ts';
import { RetrievalContextConfigValidator } from '../config/retrievalContextConfigValidator.ts';
import { ContextPolicyConfigValidator } from '../config/contextPolicyConfigValidator.ts';
import { RetrievalContextSupply } from '../context/retrievalContextSupply.ts';
import { ModelQueryRewriter } from '../context/modelQueryRewriter.ts';
import { ModelReranker } from '../context/modelReranker.ts';
import { CacheHitRateWatch } from '../observability/cacheHitRateWatch.ts';
import type { EventPersister } from './loop/eventPersister.ts';
import { CancellationToken } from './loop/cancellationToken.ts';
import { Id } from '../util/id.ts';
import { WorkspaceIdentity } from '../util/workspaceIdentity.ts';
import { log, Logger } from '../util/logger.ts';
import {
  PlanningDirective,
  TaskComplexityClassifier,
} from './planning/taskComplexityClassifier.ts';
import type { OmniHarnessRuntime } from '../../contracts/ports/composition/omniHarnessRuntime.ts';

/**
 * 回合时限默认值：30 分钟软提醒 + 8 小时硬熔断（LR-05，2026-10-20 从 1 小时提高）。
 *
 * 为什么要有默认（2026-10-20）：`maxSteps=0`（不设步数上限）且 `OMNI_LOOP_MAX_MS` 默认关闭时，
 * 一个回合唯一的刹车是「模型自己愿意收尾」。实测 20 分钟级任务已经出现，长会话需要一个
 * **可预期的最坏情况**。软提醒只注入一条「开始收尾」消息，不打断；硬熔断才终止。
 * 可用 `OMNI_LOOP_SOFT_MS=0` / `OMNI_LOOP_MAX_MS=0` 分别关闭。
 */

// AgentResult 契约已上移至 ports/agent.ts（端口契约），此处 re-export 以保公开 API 稳定。
export type { AgentResult };

/**
 * @beta
 * Agent：事件溯源式回合执行器（模型 → 工具 → 审批 → 沙箱 → 回灌 → 收敛）。
 */
export class Agent implements AgentPort {
  /** 核心运维开关（`OMNI_*` 唯一解析处）。 */
  private readonly flags = RuntimeFlags.fromProcess();
  /** 在跑会话运行时（登记 / 取消 / write-behind / 回卷生命周期，按 sessionId 隔离）。 */
  private readonly sessions: AgentSessionRuntime;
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
   * 回合末把进度追加到 `.omniharness/tasks/<slug>/progress.md`，完成闸门外层补一道收尾检查清单。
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
  /** 缓存守卫观测器（M65，可选）：门限配置才构造；回合收尾以台账累计面活判定。 */
  private readonly cacheWatch: CacheHitRateWatch | undefined;

  public constructor(
    /** 运行时组合根：提供模型、工具、审批、沙箱、存储、事件总线等全部依赖。 */
    private readonly runtime: OmniHarnessRuntime,
    /** 可选技能注册表：会话启动时按 prompt 匹配命中技能，渲染为 system 事件注入。 */
    skills?: SkillRegistry,
  ) {
    // 缺省取**运行时组合根里那一份**（`ResolvedConfig.skillRegistry`，由 `assembleSkillStack` 装配）。
    //
    // 为什么必须在这里兜底，而不是要求每个调用点显式传：实测 11 个 `new Agent(runtime)` 调用点里
    // **只有 1 个**（server 的 agentRuntimeHost）传了技能注册表 ⇒ 配置文件/CLI 受种的技能在
    // CLI、子代理、工作流、eval 等全部路径上**从不注入**（声明支持、全链路静默失效）。
    // 默认取运行时这份之后，任何新增调用点都不会再漏，也不需要各自记住这件事。
    this.injector = new SessionInjector({
      skills: skills ?? runtime.config.skillRegistry,
      longTermMemory: runtime.longTermMemory,
      trustedOnly: this.flags.trustedMemoryOnly,
    });
    this.autoCheckpoints = new CheckpointManager(runtime.storage, {
      workspaceRoot: runtime.config.workspaceRoot,
    });
    this.sessions = new AgentSessionRuntime(runtime.storage, runtime.events, this.autoCheckpoints);
    this.longHorizon = new LongHorizonCoordinator({
      workspaceRoot: runtime.config.workspaceRoot,
    });
    this.delegationUsage =
      runtime.config.delegationUsage ??
      (runtime.config.delegation === undefined
        ? undefined
        : {
            used: 0,
            ...(runtime.config.delegation.authority.maxCalls !== undefined
              ? { maxCalls: runtime.config.delegation.authority.maxCalls }
              : {}),
          });
    // M59 能力数据流防火墙：capflow.mode 配置且非 off 才构造（台账 + 策略一起）；
    // 策略文件（默认 defaults/capflow-policy.json 或 policyPath）不合 Schema 构造即抛
    // ——fail-closed 在启动期暴露，绝不静默回落宽松策略。
    const capflowMode = runtime.config.capflow?.mode;
    if (capflowMode !== undefined && capflowMode !== 'off') {
      const ledger = new CapabilityLedger();
      this.capflowAssessor = new CapFlowPolicy(
        capflowMode,
        runtime.config.capflow?.policyPath,
        ledger,
      );
    }
    // M65 缓存守卫：门限配置才构造观测器（缺省 off 零行为）。回合收尾以读数台账累计面
    // （Σ/Σ 口径，与容量统计服务同源）活判定——跌破门限 warn 告警，只观察不阻断。
    const hitRateFloor = ContextPolicyConfigValidator.resolve(
      runtime.config.contextPolicy,
    ).cacheGuard.hitRateFloor;
    if (hitRateFloor !== undefined) {
      this.cacheWatch = new CacheHitRateWatch(hitRateFloor * 100);
    }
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
    const rbac = this.runtime.config.rbac;
    const policySnapshot = PolicySnapshotBuilder.build({
      approval: this.runtime.approvals.name,
      sandbox: this.runtime.sandbox.name,
      rbac: {
        enabled: rbac?.enabled === true,
        ...(rbac?.role !== undefined ? { role: rbac.role } : {}),
        ...(rbac?.roles !== undefined ? { roles: rbac.roles } : {}),
      },
      promptInjectionGuard: EnforcementModeResolver.modeOf(
        this.runtime.config.promptInjectionGuard,
      ),
      provenanceGuard: this.flags.provenanceGuard,
      intentPolicy: ToolIntentPolicy.modeFromEnv(),
      selfVerify: this.runtime.config.selfVerify?.enabled === true,
      memoryTrustedOnly: this.flags.trustedMemoryOnly,
      planMode: this.runtime.config.planMode === true,
      exposureMode: ToolExposurePlanner.modeFromEnv(),
      tools: this.runtime.config.tools.list().map((tool) => tool.name),
    });
    const hasMeta = eventLog.all().some((event) => event.type === 'session_meta');
    if (mode === 'run' || !hasMeta) {
      // 归属标记**写归一值**：会话存档是全局的，归属只靠这个字符串；本机实测同一项目曾被写成
      // `D:\x` / `D:/x` / 跑测子目录三种拼写，导致侧栏按项目归类失准（2026-10-07 用户报）。
      // 同时记模型名：`mock` 会话必须能在列表/统计里被识别出来（本机 152 个会话里 144 个是 mock）。
      const manifest = RunManifestBuilder.build({
        workspace: WorkspaceIdentity.normalize(this.runtime.config.workspaceRoot),
        model: this.runtime.model.name,
        ...(this.runtime.config.reasoning !== undefined
          ? { reasoning: this.runtime.config.reasoning }
          : {}),
        planMode: this.runtime.config.planMode === true,
        exposureMode: ToolExposurePlanner.modeFromEnv(),
        tools: this.runtime.config.tools.list().map((tool) => tool.name),
        prompt,
        policySnapshotHash: policySnapshot.snapshotHash,
      });
      recorder.sessionMeta(
        WorkspaceIdentity.normalize(this.runtime.config.workspaceRoot),
        this.runtime.model.name,
        manifest,
      );
    }
    // P0 AAT：策略快照进审计链（执行前决策记录据此绑定；策略变化时每回合追加一条）。
    if (this.runtime.config.auditRecords === true) {
      AuditRecorder.fromSink(recorder).append({
        kind: 'policy_snapshot',
        at: new Date().toISOString(),
        snapshot: policySnapshot,
      });
    }
    return policySnapshot.snapshotHash;
  }

  /**
   * 复杂任务在用户消息前注入回合级规划要求（`OMNI_PLANNING_GUARD=0` 可关）。
   * @param prompt 本轮任务文本。
   * @param recorder 会话记录器。
   * @returns 无返回值。
   */
  private maybeRequirePlanning(prompt: string, recorder: SessionRecorder): void {
    if (!PlanningDirective.enabled() || prompt.trim() === '') {
      return;
    }
    const complexity = TaskComplexityClassifier.assess(prompt);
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
    return this.continueSession(undefined, prompt, sessionId ?? Id.id('sess'), images, files);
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
    return this.continueSession(sessionId, prompt, sessionId, images, files);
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
    return this.continueSession(sourceSessionId, prompt, Id.id('sess'), images, files);
  }

  /**
   * 读取会话事件（**纯读、零副作用**）——只读消费者（容量面板 / trace 自省 / 变更面板 /
   * 回退服务）一律走这一条。
   *
   * ## 与 `replay` 的分工（2026-10-09 修，此前两者是同一个函数）
   *
   * `replay` 做两件事：① 读事件；② **把全部历史重新广播到事件总线**（供"客户端要重建视图"的
   * 路径）。而上面那几个消费者只想要 ① —— 它们此前却在调 `replay`，于是：
   *   · **读的是磁盘**（write-behind，回合头一两秒盘上为空）⇒ 容量面板在回合进行中显示全零；
   *   · **每调一次就把整段历史重播一遍**：容量面板在忙时每 2s 调一次 `context.usage`，
   *     实测每次调用都在 /events 上多出重播事件（正对照已证明 SSE 通路是活的）。
   *
   * 换成这个纯读入口后，两个毛病一起消失：**在跑会话读内存事实源**（实时、无延迟），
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
      this.runtime.events.emit(event);
    }
    return events;
  }

  /**
   * 会话续跑通用流程：注入历史 → 记录输入 → 跑回合 → 持久化。
   *
   * run/resume/fork 三种模式的汇聚点：run 建全新事件流；resume/fork 先 hydrate
   * 源会话历史，再绑定取消令牌与 write-behind 持久化器跑 TurnRunner，finally
   * 兜底落盘，最后按需跑进化闭环与燧内核收尾。
   *
   * @param sourceId 历史来源会话 ID；undefined 表示全新会话（run 模式）。
   * @param prompt 本轮用户指令；resume 模式下空串触发崩溃恢复引导。
   * @param sessionId 本会话的事件流 ID（resume 与 sourceId 相同，fork 为新 ID）。
   * @param images 可选图片内容数组，随首条用户消息送入模型。
   * @param files 可选文件附件数组，随首条用户消息送入模型。
   * @returns 会话执行结果：sessionId、最终文本、步数与全部事件。
   */
  private async continueSession(
    sourceId: string | undefined,
    prompt: string,
    sessionId: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
  ): Promise<AgentResult> {
    const mode: 'run' | 'resume' | 'fork' =
      sourceId === undefined ? 'run' : sessionId === sourceId ? 'resume' : 'fork';
    // 引擎层单飞锁（2026-11-08 审计 P0）：**必须在第一个 await 之前同步预留槽位**。
    // 旧实现只在 hydrate 之后（`sessions.open`）登记在跑会话，而并发检查发生在这里：
    // 两个 `resume(sameId)` 都通过检查、各自 hydrate、各自跑回合，回合同的**全量快照覆盖写**
    // 互相覆盖（存档内容取决于完成顺序，模型上下文与磁盘事实源分叉）。
    // 预留与释放走同一个身份令牌，任何出口（含 TurnRunner 构造抛错）都不会泄漏槽位；
    // 释放挂在 Promise 的 `.finally` 上——正常收尾、回合异常、构造抛错三条路径统一归还。
    const releaseSlot = this.sessions.reserve(sessionId);
    // 单次会话绑定一个 traceId，期间所有结构化日志自动携带（AsyncLocalStorage 传播）。
    return log.withTrace(Logger.nextTraceId(sessionId), async () => {
      log.info('session.start', { sessionId, mode, sourceId });
      const eventLog = new AppendOnlyEventLog();
      if (sourceId !== undefined) {
        eventLog.hydrate(await this.runtime.storage.load(sourceId));
      }
      const recorder = new SessionRecorder(
        eventLog,
        this.runtime.events,
        sessionId,
        this.runtime.retrieval,
      );
      // 效果日志：崩溃恢复对账（一次接入缺省开；Agent 直构默认关）。
      const effectJournal =
        this.runtime.config.effectJournal === true
          ? EffectJournal.open(
              EffectJournal.pathFor(this.runtime.config.workspaceRoot, sessionId),
            )
          : undefined;
      // 单次授权台账：与审计记录同源开启（AAT §6.4；执行前 consume，重启后拒绝复用）。
      const authorizationLedger =
        this.runtime.config.auditRecords === true
          ? AuthorizationLedger.open(
              AuthorizationLedger.pathFor(this.runtime.config.workspaceRoot, sessionId),
            )
          : undefined;
      // 开场依赖（技能/规划/长时程）：以箭头回调注入，避免把 Agent 的私有方法暴露给 setup。
      // `openSession` 的返回值为本会话策略快照哈希：开场同步执行，随后注入 StepRunner 供审计链使用。
      let policySnapshotHash = '';
      const effectivePrompt = AgentTurnSetup.beginTurn(
        {
          openSession: (rec, log, text, id, turnMode) => {
            policySnapshotHash = this.openSession(rec, log, text, id, turnMode);
          },
          requirePlanning: (text, rec) => this.maybeRequirePlanning(text, rec),
          beginLongHorizon: (text, rec, id) => this.longHorizon.begin(text, rec, id),
          resolveInterrupted: (call) => effectJournal?.explain(call.callId),
        },
        { mode, prompt, sessionId, eventLog, recorder, images, files },
      );
      const effort = AgentTurnSetup.executorReasoningEffort(
        this.runtime.config.reasoning,
        effectivePrompt,
      );
      // V2：会话级取消令牌（贯穿模型请求 fetch）+ 增量持久化器（write-behind）+ 回卷回调，按 sessionId 登记。
      let outcome: TurnOutcome;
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
      try {
        opened = this.sessions.open(sessionId, recorder, eventLog);
        // 信息保全：本回合的历史文档不参与检索索引淘汰（会话结束才释放）。
        this.runtime.retrieval.retainSession?.(sessionId);
        const runner = this.buildTurnRunner(
          recorder,
          opened.entry.cancel,
          opened.entry.persister,
          effort,
          policySnapshotHash,
          effectJournal,
          authorizationLedger,
        );
        opened.bindRunner(runner);
        outcome = await runner.run({
          sessionId,
          workspaceRoot: this.runtime.config.workspaceRoot,
          // 2026-11-12 审计 P1：回合级取消断言此前是死代码——context.signal 从未被接线，
          // signal 忽略型（本地/mock）模型的回合在 Stop 后照常产出「完成」结果。
          // 现在把会话令牌的 AbortSignal 传入回合上下文，回合起点/步边界的 assertNotAborted 生效。
          signal: opened.entry.cancel.toAbortSignal(),
          ...(this.runtime.config.delegation !== undefined
            ? { delegation: this.runtime.config.delegation }
            : {}),
          ...(this.runtime.config.delegationSigner !== undefined
            ? { delegationSigner: this.runtime.config.delegationSigner }
            : {}),
          ...(this.delegationUsage !== undefined
            ? { delegationUsage: this.delegationUsage }
            : {}),
          ...(this.runtime.config.delegationTrust !== undefined
            ? { delegationTrust: this.runtime.config.delegationTrust }
            : {}),
          ...(this.runtime.config.delegationRevocations !== undefined
            ? { delegationRevocations: this.runtime.config.delegationRevocations }
            : {}),
        });
        // M64 prompt cache 一等公民：回合收尾把最近一步缓存读数记录进内核级台账
        // （哨兵 context 分区呈现；runtime 未注入台账时零开销跳过）。截断/预算熔断的
        // 正常返回（非抛错）同样记录——观测面不做成功偏采样。
        const cacheReadout = runner.contextReadoutOf;
        if (cacheReadout !== undefined) {
          this.runtime.contextCacheReadout?.record(cacheReadout);
          // M65 缓存守卫：门限配置时以台账累计面（Σ/Σ 口径）活判定——跌破即 warn
          // （CacheHitRateWatch 只告警不阻断；样本不足它自静默）。仅在新读数到达时判定，
          // 不重复告警同一累计值。
          const cacheTotals = this.runtime.contextCacheReadout?.totals();
          if (this.cacheWatch !== undefined && cacheTotals !== undefined) {
            this.cacheWatch.inspect({
              promptTokens: cacheTotals.promptTokens,
              cachedPromptTokens: cacheTotals.cachedPromptTokens,
              calls: cacheTotals.calls,
              hitRate:
                cacheTotals.promptTokens > 0
                  ? Math.round((cacheTotals.cachedPromptTokens / cacheTotals.promptTokens) * 1000) / 10
                  : undefined,
              ...(cacheReadout.prefixReuseRatio !== undefined
                ? { prefixReuseRatio: cacheReadout.prefixReuseRatio }
                : {}),
            });
          }
        }
      } catch (error) {
        // 回合失败必须留痕（语义见 noteTurnFailure）；异常本身仍按原语义向上抛。
        // open 之前的失败没有取消令牌，也就没有「回合」可留痕。
        if (opened !== undefined) {
          Agent.noteTurnFailure(sessionId, recorder, opened.entry.cancel, error);
        }
        throw error;
      } finally {
        // 2026-11-08 审计 P1：失败回合的出口也必须释放共享 `turnDiff` 基线——`closeTurn`
        // （`TurnRunner` 的正常收尾）在异常路径不会执行，留着会让下一回合误报 `turn_diff`。
        // 与 `TurnRunner.run` 的起点重置构成双保险（此处同时覆盖回合间窗口）。
        this.runtime.turnDiff?.reset(sessionId);
        // 长时程进度：只 append 一行摘要（用户提示 / 工具失败 / verify 结论），不写回上下文。
        await this.longHorizon.finish(sessionId, recorder);
        // 只有真正登记成功的会话才需要（也才能）反登记；open 抛错时它已自行回滚。
        if (opened !== undefined) {
          const finished = await this.sessions.finish(
            sessionId,
            opened.entry,
            eventLog,
            opened.entry.persister,
          );
          persistedAt = finished.persistedAt;
          persistenceError = finished.error;
        }
        // 回合结束仍未消费的 steering（含图片/附件）必须释放：旧实现只在 `take` 抽空时删键，
        // 对未在跑会话 enqueue 的项会永久驻留（2026-11-10 内存审计）。丢弃要留痕，不静默。
        const droppedSteering = this.steering.clear(sessionId);
        if (droppedSteering > 0) {
          log.warn('session.steering.dropped', { sessionId, count: droppedSteering });
        }
        // 回合结束：本会话文档重新进入检索索引的可淘汰集合。
        this.runtime.retrieval.releaseSession?.(sessionId);
      }
      // P1 进化闭环（可选、零破坏）：任务完成后若注入了 evolution 且 autoRun 开启，
      // 在 fail-closed 门禁下跑一轮 发现→评估→晋升。异常不影响主任务（fail-closed）。
      await this.runEvolutionIfEnabled(sessionId);
      // 仅当收尾阶段（evolution/spark）又产生了新事件时才回写，避免长会话重复全量落盘。
      if (eventLog.size() !== persistedAt) {
        persistenceError = await this.sessions.save(sessionId, eventLog.all());
      }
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
      return Agent.resultOf(sessionId, outcome, eventLog.all(), {
        persisted: persistenceFailure === undefined,
        ...(persistenceFailure === undefined ? {} : { error: persistenceFailure }),
      });
    }).finally(releaseSlot);
  }

  /**
   * 组装任务结果（把回合产出映射为端口契约的 `AgentResult`）。
   *
   * `truncated` / `aborted` 如实透传：「步数耗尽」不等于「任务完成」，子代理与工作流步骤据此
   * 避免把兜底摘要读成完成（2026-09-26 审计 F10）。
   * @param sessionId 会话 ID。
   * @param outcome 回合结果。
   * @param events 本会话全部事件。
   * @returns 端口契约的任务结果。
   */
  private static resultOf(
    sessionId: string,
    outcome: TurnOutcome,
    events: readonly SessionEvent[],
    persistence: { readonly persisted: boolean; readonly error?: string } = { persisted: true },
  ): AgentResult {
    return {
      sessionId,
      finalText: outcome.finalText,
      steps: outcome.steps,
      events,
      truncated: outcome.truncated,
      aborted: outcome.aborted,
      // 2026-11-07 审计 P1-19：落盘是 fail-soft，但结果里必须能看见「本回合是否落盘成功」。
      persisted: persistence.persisted,
      ...(persistence.error === undefined ? {} : { persistenceError: persistence.error }),
      // G3-V2：验证状态如实透传（`unverified` 不得被上层读成"验证通过"）。
      verificationState: outcome.verificationState,
      // 2026-10-28：子代 token 用量必须回传，否则父级看不到派生成本（audit A4）。
      usageTokens: outcome.usageTokens,
    };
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
   * @returns 装配好的 TurnRunner，负责驱动 step 循环直到任务完成或熔断。
   */
  private buildTurnRunner(
    recorder: SessionRecorder,
    cancel: CancellationToken,
    persister: EventPersister,
    reasoningEffort: ReasoningEffort | undefined,
    policySnapshotHash: string,
    effectJournal: EffectJournal | undefined,
    authorizationLedger: AuthorizationLedger | undefined,
  ): TurnRunner {
    // 压缩器先建为局部量：M60 检索供给要共享它的 TokenEstimator（消并行缓存栈，M8-P2 纪律）。
    const compactor = AgentCompactor.build(this.runtime, this.calibration);
    // M60 检索供给：配置开启才构造（off ⇒ undefined ⇒ 零行为变更）。归 StepRunnerDeps
    // （与 capflow 同课：spread 透传绕过 TS 超属性检查）。审计出口接 recorder——
    // 机读留证（docIds/分数/丢弃计数）落事件日志，投影侧按 `OMNI_RETRIEVAL_V1` 标记剔除。
    const retrievalPolicy = RetrievalContextConfigValidator.resolve(this.runtime.config.retrievalContext);
    const retrievalContext =
      retrievalPolicy.mode === 'off'
        ? undefined
        : new RetrievalContextSupply({
            retrieval: this.runtime.retrieval,
            policy: retrievalPolicy,
            estimatorOf: (text) => compactor.estimatorOf().estimate(text),
            ...(this.runtime.budgetDegrade !== undefined
              ? { budgetDegrade: this.runtime.budgetDegrade }
              : {}),
            // M40/工具面同款口径：弱证据阈值覆盖透传（review-r5 P2-4），供给面不另设基线。
            ...(this.runtime.config.promptInjectionGuardThresholds !== undefined
              ? { thresholds: this.runtime.config.promptInjectionGuardThresholds }
              : {}),
            // M66 查询改写：rewriter=model 且主模型在位才接（off 缺省零行为）。
            ...(retrievalPolicy.rewriter === 'model'
              ? { rewriter: new ModelQueryRewriter(this.runtime.model) }
              : {}),
            // M67 检索精排：rerank=model 才接（off 缺省零行为；降档时供给侧跳过）。
            ...(retrievalPolicy.rerank === 'model'
              ? { reranker: new ModelReranker(this.runtime.model) }
              : {}),
            audit: (report) => {
              recorder.system(RetrievalContextSupply.encodeReport(report));
              // M68 注入面回授：有片段注入上下文 ⇒ 台账授予 injected-untrusted 能力
              // （独立于工具执行来源；幂等）。丢弃/跳过不算注入（内容未进注意力）。
              if (report.injected.length > 0) {
                this.capflowAssessor?.observeInjection?.();
              }
            },
          });
    // M63 上下文工程策略：解析降档阶梯（缺省两级全关 = 当前行为快照；解析与校验同源）。
    const contextPolicy = ContextPolicyConfigValidator.resolve(this.runtime.config.contextPolicy);
    const step = new StepRunner({
      model: this.runtime.model,
      // M59 能力数据流防火墙：Agent 持有的 assessor（off/未配置为 undefined，零行为变更）。
      // 归 StepRunnerDeps——执行器在审批门之前读它（放错进 TurnRunner 字面量的教训见
      // PLAN-2026-11-R4 实施记录：spread 透传绕过了 TS 超属性检查，机检后才暴露）。
      ...(this.capflowAssessor !== undefined ? { capflow: this.capflowAssessor } : {}),
      // M60 检索供给：off/未配置为 undefined，零行为变更。
      ...(retrievalContext !== undefined ? { retrievalContext } : {}),
      // M63 降档阶梯（声明式策略；缺省两级全关 = 当前行为快照）。
      contextPolicy,
      tools: this.runtime.tools,
      approvals: this.runtime.approvals,
      sandbox: this.runtime.sandbox,
      gate: this.runtime.gate,
      toolResourceGate: this.runtime.toolResourceGate,
      supervisor: this.runtime.supervisor,
      recorder,
      sessionId: recorder.sessionId(),
      compactor,
      calibrator: this.calibration,
      // M45 校准自主性观测口 + M47 共形证据源：enabled 时由组合根装配（同一实例）。
      ...(this.runtime.config.calibratedApproval !== undefined
        ? {
            calibration: this.runtime.config.calibratedApproval,
            conformalEvidence: this.runtime.config.calibratedApproval,
            calibrationUnitsJournal: this.calibrationUnitsJournal,
          }
        : {}),
      fragments: this.runtime.config.fragments,
      native: this.runtime.native,
      spiller: this.runtime.spiller,
      // M19-c：过载降级装配——config.fallbackModel 注入 StepRunner（LR-04 消费点首次接通）。
      ...(this.runtime.config.fallbackModel !== undefined
        ? { fallbackModel: this.runtime.config.fallbackModel }
        : {}),
      // M19-e：工具看门狗（缺省 600000，0 = 关闭）。
      toolCallTimeoutMs: this.runtime.config.toolCallTimeoutMs,
      ...(this.runtime.attachmentSpiller !== undefined
        ? { attachmentSpiller: this.runtime.attachmentSpiller }
        : {}),
      discovery: this.runtime.discovery,
      escalation: this.runtime.escalation,
      elevatedSandbox: this.runtime.elevatedSandbox,
      hooks: this.runtime.hooks,
      live: this.runtime.live,
      promptInjectionGuard: this.runtime.config.promptInjectionGuard,
      promptInjectionGuardWeakPolicy: this.runtime.config.promptInjectionGuardWeakPolicy,
      promptInjectionGuardThresholds: this.runtime.config.promptInjectionGuardThresholds,
      reasoningEffort: reasoningEffort,
      // 单次输出上限（env 可选）：给长会话一个成本上界；未设则端点默认。
      maxOutputTokens: AgentLimits.maxOutputTokens(),
      // U2：repo-map 上下文注入。默认开；env OMNI_REPO_MAP=0 关闭（不增 config schema，避免破 fail-closed 校验）。
      workspaceRoot: this.runtime.config.workspaceRoot,
      repoMapEnabled: this.flags.repoMapEnabled,
      // P2.2 单例收敛：引擎实例由组合根（memoryStackAssembler）构造，经 ResolvedConfig 注入。
      repoMapContext: this.runtime.config.repoMapContext,
      // U3 混合检索：仅当运行时注入了 embedding（env OMNI_SEMANTIC_RECALL=1 构造适配器）才走混合路径。
      embedding: this.runtime.embedding,
      // P5 自动降档：预算计量桥成的只读端口；非空且置位时 StepContextBuilder 收敛检索预算。
      budgetDegrade: this.runtime.budgetDegrade,
      // V2：取消信号贯穿模型请求（cancel() → fetch 中断）。
      signal: cancel.toAbortSignal(),
      // 上下文窗口：容量快照的百分比分母（env OMNI_CONTEXT_WINDOW 优先 → 模型名表 → 缺省）。
      contextWindowTokens: AgentCompactor.resolveContextWindow(this.runtime),
      // 外置附件根：相对 path 由 ContextAssembler 按 sessions 目录拼绝对路径水合。
      attachmentRoot: this.runtime.storage.location,
      // P0 AAT：执行前决策记录（库级默认关；OmniKernel.create 缺省开）。
      auditRecords: this.runtime.config.auditRecords === true,
      policySnapshotHash,
      ...(this.runtime.config.auditPrincipal !== undefined
        ? { auditPrincipal: this.runtime.config.auditPrincipal }
        : {}),
      // P0 CTA：污点隔离模式 + 可选 step-up 端口 + 签名身份。
      ctaMode: this.runtime.config.ctaMode,
      ...(this.runtime.config.ctaStepUp !== undefined
        ? { ctaStepUp: this.runtime.config.ctaStepUp }
        : {}),
      ...(this.runtime.config.identity !== undefined
        ? { ctaSigner: this.runtime.config.identity }
        : {}),
      ...(effectJournal !== undefined ? { effectJournal } : {}),
      ...(authorizationLedger !== undefined ? { authorizationLedger } : {}),
    });
    return new TurnRunner({
      stepRunner: step,
      recorder,
      maxSteps: this.runtime.config.maxSteps,
      turnDiff: this.runtime.turnDiff,
      longTerm: this.runtime.longTermMemory,
      extractor: this.runtime.memoryExtractor,
      loopGuard: LoopGuard.fromEnv(),
      // 增量持久化器：EventPersister 由 continueSession 创建并管理生命周期，
      // TurnRunner 只在每步调 schedule()——但构造签名要实例，故由调用方显式传入
      // （2026-09-22：不再读 `this.currentPersister` 单字段，避免并发回合互相覆盖）。
      persister,
      // V2.1 token 预算（B4）：config 优先，env OMNI_TURN_TOKEN_BUDGET 兜底，均缺省关闭。
      tokenBudget: AgentLimits.tokenBudget(this.runtime.config.turnTokenBudget),
      // M57 回合成本信封：配置 turnCostEnvelopeUsd > 0 且预算计量桥端口在位（有 spentUsd
      // 读数）才构造——二者缺一信封关闭（absent 如实，不假装拦截）。
      ...(this.runtime.config.turnCostEnvelopeUsd !== undefined &&
        this.runtime.config.turnCostEnvelopeUsd > 0 &&
        this.runtime.budgetDegrade !== undefined
        ? {
            turnCostEnvelope: new TurnCostEnvelope(
              this.runtime.budgetDegrade,
              this.runtime.config.turnCostEnvelopeUsd,
            ),
          }
        : {}),
      // 完成闸门（A1 收口）：实现由**组合根**经端口注入（`runtime.completionGateFactory`），
      // core 不认识任何具体闸门——写时自验证已启用则读它的结论；未启用则回合末尾现跑一次
      // （显式 enabled:false 才两者皆无）。缺省未注入＝不设闸门（旧行为）。
      // 长时程任务在其外层再包一道收尾检查清单（配置了 verifyCommand 且未通过 → 注入一次）。
      completionGate: Agent.buildCompletionGate(
        this.runtime,
        this.longHorizon,
        recorder.sessionId(),
      ),
      // P4：成功轨迹自动沉淀/下一回合召回；runtime 未注入即零行为。
      workflowMemory: this.runtime.workflowMemory,
      // LR-06：每 20 步自动落一次事件检查点（无文件快照；文件面仍由 checkpoint 工具负责）。
      autoCheckpoints: this.autoCheckpoints,
      // VER-06：reviewer 默认注入（Runtime 装配）；这里只决定 blocker/major 是否阻断。
      reviewer: this.runtime.reviewer,
      reviewBlock: this.flags.reviewBlock,
      // 待办未完成时的一次纠偏（模型容易把“计划写完”当“任务做完”）。
      todo: this.runtime.config.todo,
      // 软 token 预算：默认 5M（硬预算配置时取其 80%），只提醒收尾、不截断。
      softTokenBudget: AgentLimits.softTokenBudget(this.runtime.config.turnTokenBudget),
      steering: () => this.steering.take(recorder.sessionId()),
    });
  }

  /**
   * 任务完成后可选跑一轮进化闭环（autoRun 开启时）。异常被吞，绝不连累主任务。
   * @param sessionId 触发本轮进化的会话 ID，仅用于结构化日志关联。
   
   * @returns 无返回值。
   */
  private async runEvolutionIfEnabled(sessionId: string): Promise<void> {
    const evo: EvolutionController | undefined = this.runtime.evolution;
    if (evo === undefined || !evo.autoRun) {
      return;
    }
    try {
      const verdicts = await evo.cycle();
      const promoted = verdicts.filter((v: PromotionVerdict) => v.promoted).length;
      log.info('evolution.cycle', {
        sessionId,
        evaluated: verdicts.length,
        promoted,
        budget: evo.budgetUsed(),
      });
    } catch (err) {
      log.warn('evolution.cycle.failed', { sessionId, error: String(err) });
    }
  }

  /**
   * 组装完成闸门：组合根工厂产的既有闸门 + 长时程收尾检查清单（按会话决定是否包）。
   * @param runtime 运行时组合根。
   * @param longHorizon 长时程协调器。
   * @param sessionId 会话 id。
   * @returns 生效闸门；两者皆无时为 undefined。
   */
  private static buildCompletionGate(
    runtime: OmniHarnessRuntime,
    longHorizon: LongHorizonCoordinator,
    sessionId: string,
  ): CompletionGate | undefined {
    const inner = runtime.completionGateFactory?.({
      tools: runtime.tools,
      selfVerify: runtime.config.selfVerify,
      workspaceRoot: runtime.config.workspaceRoot,
    });
    const lastFailure = runtime.tools.lastFailure?.bind(runtime.tools);
    return longHorizon.checklistFor(sessionId, inner, lastFailure);
  }

  /**
   * 回合失败留痕（2026-10-24 实测，sess_mvm80p5g_1 复盘）：端点故障/欠费等让回合崩掉时，
   * 异常原样上抛、finally 只落盘已产生的事件——转录里只剩一条 user 消息、零响应零原因。
   * 这里把失败原因写进事件流（并随记录器广播到 SSE），让「为什么没有回复」在会话里永久可见。
   * 用户主动中止不是失败（客户端已有「已中止」收口），不记。
   * @param sessionId 会话 ID（日志用）。
   * @param recorder 会话记录器：写入并广播 system 事件。
   * @param cancel 会话取消令牌：已取消即用户中止，跳过留痕。
   * @param error 回合抛出的异常（取消息做留痕文本）。
   * @returns 无返回值。
   */
  private static noteTurnFailure(
    sessionId: string,
    recorder: SessionRecorder,
    cancel: CancellationToken,
    error: unknown,
  ): void {
    if (cancel.isCancelled) return;
    const message = ErrorMessage.of(error);
    log.warn('session.turn.failed', { sessionId, error: message });
    recorder.system(HarnessTexts.turnFailure(message));
  }
}
