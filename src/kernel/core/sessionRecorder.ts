import { EventSequence } from '../../foundation/eventSequence.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { SessionView } from '../../contracts/ports/runtime/agent/sessionView.ts';
import type { SteeringItem } from './steering/steeringQueue.ts';
import type { RunManifest } from '../../contracts/ports/runtime/runManifest.ts';
import type { AuditEventPayload } from '../../contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import { RequiredObserverError } from '../../contracts/errors/requiredObserverError.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { ToolResultMachineFields } from '../../contracts/ports/tool/tool/toolResultMachineFields.ts';
import type { RetrievalPort } from '../../contracts/ports/retrieval/retrievalPort.ts';
import type {
  ImageContent,
  FileAttachment,
  ModelContextSnapshot,
  ModelUsage,
} from '../../contracts/ports/model/model.ts';
import { AppendOnlyEventLog } from './appendOnlyEventLog.ts';
import type { EventFactory } from './eventFactory.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { SessionRetrievalIndex } from './sessionRetrievalIndex.ts';
import { ToolActivity } from './session/toolActivity.ts';

/** 会话记录器：统一"写入日志 + 广播事件"，保证可观测性不遗漏。 */
export class SessionRecorder {
  public readonly toolActivity = new ToolActivity();
  /** 本会话的事件流 ID：所有产出事件共享，保证事件归属一致。 */
  private readonly sid: string;
  /**
   * 下一条事件要用的**会话内单调序号**（2026-10-21）。
   *
   * 与上面检索用的 `seq` 是两件事：这里是事件流对账/SSE `Last-Event-ID` 的序号，
   * 回卷后从保留尾部的下一号继续，重连必须核对历史身份，不能单靠数字去重。
   */
  private eventSeq = 1;
  /** 本回合起点在事件日志中的下标（#OBS-10）；0 = 未标记，等同全文起点。 */
  private turnStartIndex = 0;
  /**
   * 本回合的任务目标文本（markTurnStart 时从全日志倒扫捕获）。
   *
   * 2026-11-11 审计 P2：user 事件先于 `markTurnStart()` 落盘（agentTurnSetup →
   * turnRunner），收窗后 `lastUserText` 倒扫窗口恒取不到本回合 prompt——reviewer
   * 的 `goal` 长期落到兜底文案（VER-06 未达成）。收窗前捕获，作为窗口内无 user
   * 事件时的回退口径。
   */
  private turnGoalText: string | undefined = undefined;
  /** 检索索引维护（只由事件派生，与落盘/广播解耦）。 */
  private readonly indexer: SessionRetrievalIndex;

  public constructor(
    /** 追加式事件日志：本会话事实（source of truth），record 先写日志再广播。 */
    private readonly log: AppendOnlyEventLog,
    /** 事件广播端口：每条事件同步推给 UI/订阅方，是可观测性出口。 */
    private readonly events: EventPort,
    /** 会话 ID：构造期一次性绑定到 sid。 */
    sessionId: string,
    /** 检索端口（#M2，可选）：记录事件时同步索引可检索文本，支持跨长对话 recall。 */
    private readonly eventFactory: EventFactory,
    public readonly diagnostics: HostLogger,
    retrieval?: RetrievalPort,
  ) {
    this.sid = sessionId;
    this.indexer = new SessionRetrievalIndex(this.sid, retrieval, diagnostics);
    const history = log.all();
    this.eventSeq = EventSequence.next(history);
    // 2026-11-07 审计 P0：resume/fork 时把历史重新索引进检索端口。
    // 旧实现只扫 maxSeq、只索引新事件 ⇒ `memory_search` 对本会话历史**静默不可召回**；
    // 而 rewindTo 又以「截断后的可索引条数」重算 seq，两处口径互斥。
    // 在构造期回填后，「索引内容 = 事件流内容」这一不变量重新成立。
    for (const event of history) {
      this.indexer.index(event);
    }
  }

  /**
   * 记录用户消息（images/files 可选，随首条用户消息送入模型，#B1/#B5）。
   * @param content 用户消息文本，进入事件流并投影进模型上下文。
   * @param images 可选图片内容数组，与文本同条消息送入模型。
   * @param files 可选文件附件数组，与文本同条消息送入模型。
   * @param synthetic 是否为 harness 注入的合成 user 消息（nudge 等）。
   * @returns 落盘并广播后的 user 事件。
   */
  public user(
    content: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    synthetic: boolean | NonNullable<SteeringItem['receipt']> = false,
  ): SessionEvent {
    const event = this.eventFactory.user(this.sid, content, images, files, synthetic === true);
    if (typeof synthetic === 'boolean') return this.record(event);
    const { turnId, messageId } = synthetic;
    return this.record({ ...event, payload: { ...(event.payload as object), turnId, messageId } });
  }

  /**
   * 记录助手消息。
   * @param content 助手回复文本（模型最终输出）。
   * @param reasoning 可选思考过程文本，与回复一并落事件流。
   * @param signature 可选思考块签名（Anthropic），供下一轮原样回传。
   * @returns 落盘并广播后的 assistant 事件。
   */
  public assistant(content: string, reasoning?: string, signature?: string): SessionEvent {
    return this.record(this.eventFactory.assistant(this.sid, content, reasoning, signature));
  }

  /**
   * 记录模型调用用量（#S29 / live 跑分成本计量）；modelName 用于按模型统计。
   * context 可选：本次请求的上下文占用快照（实测），供 UI 容量面板免重算读取。
   * requestHash 可选：本步首个请求的 prompt 稳定哈希（R10/D1），作为「回滚后请求等价」
   * 的可观测事实随该事件一起落盘。
   * @param usage 本次模型调用的 token 用量与成本计量。
   * @param modelName 产生该用量的模型名（路由/多模型时区分归属）。
   * @param context 可选的上下文占用快照（输入 token 实测口径）。
   * @param requestHash 可选的请求 prompt 哈希（见 `ModelRequestFingerprint`）。
   * @returns 落盘并广播后的 model 事件。
   */
  public usage(
    usage: ModelUsage | undefined,
    modelName?: string,
    context?: ModelContextSnapshot,
    requestHash?: string,
    timing?: import('../../contracts/ports/model/modelCallTiming.ts').ModelCallTiming,
  ): SessionEvent {
    return this.record(this.eventFactory.model(this.sid, usage, modelName, context, requestHash, timing));
  }

  /**
   * 记录会话元数据（新会话首条：创建时的工作区，供按项目收纳）。
   * @param workspace 创建会话时的工作区根目录。
   * @param model 创建会话时使用的模型名（可选；`mock` 让存档能区分演示会话）。
   * @param manifest 运行清单（模型/工具/提示指纹；旧调用可省略）。
   * @returns 落盘并广播后的 session_meta 事件。
   */
  public sessionMeta(workspace: string, model?: string, manifest?: RunManifest): SessionEvent {
    return this.record(this.eventFactory.sessionMeta(this.sid, workspace, model, manifest));
  }

  /**
   * 记录推理轨迹。
   * @param content 模型思考/推理过程文本。
   * @returns 落盘并广播后的 reasoning 事件。
   */
  public reasoning(content: string): SessionEvent {
    return this.record(this.eventFactory.reasoning(this.sid, content));
  }

  /**
   * 记录工具调用。
   * @param callId 调用 ID，与后续 tool_result 事件配对。
   * @param name 被调用工具名。
   * @param args 工具入参（原始 JSON 对象）。
   * @param thoughtSignature 可选思考签名（Gemini，下一轮原样回传）。
   * @returns 落盘并广播后的 tool_call 事件。
   */
  public toolCall(
    callId: string,
    name: string,
    args: Record<string, unknown>,
    thoughtSignature?: string,
  ): SessionEvent {
    return this.record(this.eventFactory.toolCall(this.sid, callId, name, args, thoughtSignature));
  }

  /**
   * 记录系统说明（如上下文压缩点）。
   * @param content 系统说明文本，作为 system 事件投影进模型上下文。
   * @returns 落盘并广播后的 system 事件。
   */
  public system(content: string): SessionEvent {
    return this.record(this.eventFactory.system(this.sid, content));
  }

  /**
   * 记录一条审计事件（AAT / Rule Provenance）。
   * @param payload 审计载荷（记录 + prevHash + hash）。
   * @returns 落盘并广播后的 audit 事件。
   */
  public audit(payload: AuditEventPayload | { readonly effect: Readonly<Record<string, unknown>> }): SessionEvent {
    if ('effect' in payload) return this.record({ id: crypto.randomUUID(), type: 'effect', sessionId: this.sid, timestamp: new Date().toISOString(), payload: payload.effect });
    return this.record(this.eventFactory.audit(this.sid, payload));
  }

  /**
   * 记录一条校准单元 sidecar 事件（M47）：全量/增量单元，不进模型上下文。
   * @param payload 单元证据。
   * @returns 落盘并广播后的 calibration_units 事件。
   */
  public calibrationUnits(payload: CalibrationUnitsEvidence): SessionEvent {
    return this.record(this.eventFactory.calibrationUnits(this.sid, payload));
  }

  /**
   * 记录检查点回滚墓碑（2026-11-03，盘点 BLOCKER 修复：rollback 不擦自己的历史）。
   *
   * `CheckpointManager.rollback` 把事件流截断到快照后，本轮 `assistant(tool_calls)`
   * 前驱已不存在——成功路径**不得**再落 tool_result（悬空 tool 消息会让下一轮
   * 请求被厂商 400），改由本方法在截断后的链尾追加一条自包含的 `rollback` 事件。
   * 失败路径（无检查点等）没有发生截断，走普通 tool_call/tool_result 配对。
   * @param callId 发起回滚的工具调用 ID。
   * @param ok 回滚是否成功。
   * @param note 投影给模型/审计的一句话说明。
   * @returns 落盘并广播后的 rollback 事件。
   */
  public rollback(callId: string, ok: boolean, note: string): SessionEvent {
    return this.record(this.eventFactory.rollback(this.sid, callId, ok, note));
  }

  /**
   * 记录回合级变更（#M5）：本回合 unified diff，供 UI/审计查看改了什么。
   * @param diff 本回合累积的 unified diff 文本。
   * @returns 落盘并广播后的 turn_diff 事件。
   */
  public turnDiff(diff: string): SessionEvent {
    return this.record(this.eventFactory.turnDiff(this.sid, diff));
  }

  public turnVerification(facts: Parameters<EventFactory['turnVerification']>[1]): SessionEvent {
    return this.record(this.eventFactory.turnVerification(this.sid, {
      ...facts, turnId: this.turnId,
    }));
  }

  /**
   * 记录回合挂起（R1 一等 interrupt/resume）：回合以挂起收尾，登记全部待裁决项。
   *
   * R4/p01-2：参数即 {@link PendingRequest}（单一真源），记录器不做字段挑选——挂起项的
   * `continuation`（协议续跑现场）必须原样进入事件载荷，跨进程恢复全靠它。
   * @param pendingRequests 挂起项列表（含 resumeToken 与续跑现场）。
   * @param reason 挂起原因。
   * @returns 落盘并广播后的 turn_interrupted 事件。
   */
  public turnInterrupted(
    pendingRequests: readonly PendingRequest[],
    reason: string,
  ): SessionEvent {
    return this.record(this.eventFactory.turnInterrupted(this.sid, pendingRequests, reason));
  }

  /**
   * 记录回合恢复（R1）：宿主注入 resume 命令后的审计锚。
   * @param requestId 目标挂起请求 id。
   * @param action 恢复动作（approve/deny/override）。
   * @param overrideApplied override 时的新参数（仅记录已应用标记，不重复入参正文）。
   * @returns 落盘并广播后的 turn_resumed 事件。
   */
  public turnResumed(
    requestId: string,
    action: string,
    overrideApplied?: Readonly<Record<string, unknown>> | undefined,
  ): SessionEvent {
    return this.record(this.eventFactory.turnResumed(this.sid, requestId, action, overrideApplied));
  }

  /**
   * 记录工具结果。
   *
   * R4/p03-2：`machine` 原样透传进事件 payload——`exitCode`/`errorCode` 是面板与 metrics
   * 判定「命令失败 ≠ 工具故障」的唯一机读依据（人读文本不参与判定）。
   * @param callId 对应 tool_call 的调用 ID（配对键）。
   * @param ok 工具是否执行成功。
   * @param output 成功时的输出文本（可选）。
   * @param error 失败时的错误文本（可选）。
   * @param files 工具产出的文件附件（可选，P2-⑬：`view_image` 把图片交给模型）。
   * @param machine 机读字段（可选：真实退出码 / 失败机读码）。
   * @returns 落盘并广播后的 tool_result 事件。
   */
  public toolResult(
    callId: string,
    ok: boolean,
    output?: string,
    error?: string,
    files?: readonly FileAttachment[],
    machine?: ToolResultMachineFields,
  ): SessionEvent {
    const result = this.eventFactory.toolResult(this.sid, callId, ok, output, error, files, machine);
    this.toolActivity.finish(callId);
    return this.record(result);
  }

  /**
   * 标记本回合起点（#OBS-10）：此后 `lastAssistantText()` 只认本回合产出的 assistant。
   *
   * 不标记的后果：resume/fork 会话的历史 assistant 事件混在同一条事件日志里，
   * 若本轮模型全程调工具或空输出而未产文本，`lastAssistantText()` 会取到**上一轮的
   * 历史答案**当作本轮 finalText——用户看到「上轮回答」被原样复读，且因 finalText
   * 非空，步数耗尽兜底也永不触发。这是比 hasText:false 更危险的静默错误答案。
   
   * @returns 无返回值。
   */
  private turnId = 'unstarted';

  public get verificationTurnId(): string {
    return this.turnId;
  }

  public markTurnStart(): void {
    this.turnId = this.log.latest()?.id ?? String(this.eventSeq);
    // 2026-11-11 审计 P2：收窗**前**先从全日志倒扫本回合任务文本——user 事件在
    // markTurnStart 之前落盘，收窗后窗口内不再包含它。
    this.turnGoalText = this.log.lastTextOf('user');
    this.turnStartIndex = this.log.size();
  }

  /**
   * 本回合内最新一条助手文本（不含历史回合；未标记起点时等价于全文最后一条）。
   * @returns 本回合最后一条 assistant 事件的文本；本回合无助手文本时为 undefined。
   */
  public lastAssistantText(): string | undefined {
    return this.log.lastTextOf('assistant', this.turnStartIndex);
  }

  /**
   * 本回合最近一条用户指令（VER-06：reviewer 需要任务目标，但不读父历史全文）。
   *
   * 窗口内无 user 事件（steering 未触发、prompt 在收窗前）时回退到收窗前捕获的
   * 本回合任务文本——保证 reviewer 拿到的是任务目标而非兜底文案。
   * @returns 用户消息正文；本回合没有任何用户文本时为 undefined。
   */
  public lastUserText(): string | undefined {
    return this.log.lastTextOf('user', this.turnStartIndex) ?? this.turnGoalText;
  }


  /**
   * 全部事件（上下文投影用）。
   * @returns 事件日志当前全量快照（按追加顺序）。
   *
   * M8-P0：读路径走事件日志的失效即重建共享快照——每步 5+ 次全量读取不再各付一次
   * O(n) 浅拷贝。消费方全部只读（迭代 / slice / length）；返回值冻结，误改写立即抛错
   * （fail-closed），需要可变更副本的调用点用 `log.all()`。
   */
  public allEvents(): readonly SessionEvent[] {
    return this.log.snapshot();
  }

  /**
   * 本回合开始以来的事件（VER-02：证据账本只读当前回合，不把历史成功工具当成新证据）。
   * @returns 从 `markTurnStart()` 起的事件切片。
   */
  public eventsSinceTurnStart(): readonly SessionEvent[] {
    // 快照（零拷贝读）上做切片，切片结果是全新可变数组——语义与旧实现逐位一致。
    return this.log.snapshot().slice(this.turnStartIndex);
  }

  /**
   * 回卷事件流到指定长度（**检查点回滚的唯一内存侧入口**）。
   *
   * 解决什么（2026-10-03 登记的 P1 缺陷）：`CheckpointManager.rollback` 原先只把检查点的
   * 事件写回**磁盘**，运行中会话的内存日志仍是全量 ⇒ 下一步 write-behind 落盘把回滚原样覆盖，
   * 用户看到「回滚成功」但历史没变。本方法把内存事实源一并截断，并同步三处**派生态**：
   *
   * 1. **回合起点下标** `turnStartIndex`：若它落在被截断区间之后，必须夹回新长度——否则
   *    `lastAssistantText()` 从越界下标起倒扫，会把**更早回合**的答案当成本回合结果返回
   *    （正是 #OBS-10 记录过的那类静默错答）。
   * 2. **检索序号** `seq`：重算为「截断后仍存在的内容事件数」，否则 seq 会带着已被丢弃文档的
   *    编号继续增长，召回顺序与事件流不再同序（`RetrievalDoc.seq` 的契约是单调且与事件同序）。
   * 3. **检索索引**：把被截断区间的文档从注入的 `RetrievalPort` 反注册（端口支持时），
   *    否则模型仍能经 `memory_search` 召回**已被用户撤销**的历史结论。端口不支持
   *    `remove` 时无法闭合这一层，故**显式告警**而不是静默假装已彻底回滚。
   *
   * 不负责磁盘：落盘由调用方（检查点管理器 / 事件持久化器）负责，见
   * `EventPersister.rewindTo` 的在飞写屏障。
   * @param size 截断后保留的事件条数（合法范围 0..当前长度，越界即抛错，见 `AppendOnlyEventLog.rewindTo`）。
   * @returns 被移除的事件条数。
   */
  public rewindTo(size: number): number {
    // 先取出将被移除的区间（截断后拿不到），供检索索引清理。
    const dropped = [...this.log.eventsFrom(size)];
    const removed = this.log.rewindTo(size);
    if (this.turnStartIndex > size) {
      this.turnStartIndex = size;
    }
    this.indexer.rewind(dropped, this.log.all());
    // 回滚后 seq 必须接续存档：否则下次 resume 的 assertSequence 会因跳号拒绝加载。
    this.eventSeq = EventSequence.next(this.log.all());
    return removed;
  }

  /**
   * 会话 ID。
   * @returns 本记录器绑定的会话 ID。
   */
  public sessionId(): string {
    return this.sid;
  }

  /**
   * 写入日志并广播。
   *
   * 广播逐次隔离（2026-10-03 修）：`events.emit` 是同步直调，任一监听器抛错（事件总线的
   * consumer 是外部注入，如 hooksCompat 适配器）会让 record() 在 append 之后、检索索引之前
   * 中断——事件已入日志却未索引，且异常冒进步执行器打断主流程。日志写入不可回滚，故
   * 普通广播异常只告警，必需的审计失败完成索引后再传播（对齐 `CancellationToken.cancel` 的逐监听器隔离做法）。
   *
   * @param event 待记录的会话事件（通常由 eventFactory 构造）。
   * @returns 原样返回该事件（append → emit → 索引 三步完成后）。
   */
  private record(event: SessionEvent): SessionEvent {
    // 2026-10-21：每条事件都带会话内单调 seq；旧事件（外部构造/旧存档）保持原样。
    const recorded: SessionEvent =
      event.seq === undefined ? { ...event, seq: this.eventSeq } : event;
    if (!Number.isSafeInteger(recorded.seq)) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '事件序号已达上限');
    this.eventSeq = Math.max(this.eventSeq, (recorded.seq ?? 0) + 1);
    this.log.append(recorded);
    try {
      this.events.emit(structuredClone(SessionView.visible(recorded)));
    } catch (error) {
      if (error instanceof RequiredObserverError) throw error;
      this.diagnostics.warn('session.event.emit.failed', {
        type: recorded.type,
        error: ErrorMessage.of(error),
      });
    } finally {
      this.indexer.index(recorded);
    }
    return recorded;
  }
}
