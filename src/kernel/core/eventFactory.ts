import type { TurnOutcome } from './turnRunner/turnOutcome.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type {
  ImageContent,
  FileAttachment,
  ModelContextSnapshot,
  ModelUsage,
} from '../../contracts/ports/model/model.ts';
import type { EventFactoryPort } from '../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { RunManifest } from '../../contracts/ports/runtime/runManifest.ts';
import type { TodoStatus } from '../../contracts/ports/runtime/todo/todoStatus.ts';
import type { AuditEventPayload } from '../../contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import type { ToolResultMachineFields } from '../../contracts/ports/tool/tool/toolResultMachineFields.ts';
import type { HostIds } from '../../contracts/ports/host/hostIds.ts';

/**
 * 事件工厂：统一构造各类会话事件，保证结构一致。
 *
 * `OOP 收口`（2026-09-11）：原静态方法族改为实例方法，消除 `static`。
 * 无隐式状态，同一实例可并发复用（默认实例见文件末尾组合根门面）。
 */
export class EventFactory implements EventFactoryPort {
  public constructor(private readonly ids: HostIds) {}

  /**
   * 构造一条用户事件（images/files 可选，多模态输入，#B1/#B5）。
   * @param sessionId 事件归属的会话 ID。
   * @param content 用户消息文本。
   * @param images 可选图片内容数组（非空才写入 payload）。
   * @param files 可选文件附件数组（非空才写入 payload）。
   * @param synthetic 是否为 harness 注入的合成 user 消息（nudge 等）：模型仍要看到它，
   *   但任务文本推导（工具暴露 / repo-map）必须跳过——否则 nudge 会污染「用户意图」。
   * @returns 结构完整的 user 事件（未落盘，由调用方决定去留）。
   */
  public user(
    sessionId: string,
    content: string,
    images?: readonly ImageContent[],
    files?: readonly FileAttachment[],
    synthetic = false,
  ): SessionEvent {
    const payload: Record<string, unknown> = { content };
    if (images !== undefined && images.length > 0) {
      payload['images'] = images;
    }
    if (files !== undefined && files.length > 0) {
      payload['files'] = files;
    }
    if (synthetic) {
      payload['synthetic'] = true;
    }
    return this.base(sessionId, 'user', payload);
  }

  /**
   * 构造一条助手事件。reasoning 可选：DeepSeek v4 等推理模型的思考链，
   * 直接挂在 payload.reasoning 上供 contextAssembler 投影时取用，避免依赖
   * 「reasoning 事件先于 assistant 事件到达」的脆弱顺序假设（#OBS-5）。
   * @param sessionId 事件归属的会话 ID。
   * @param content 助手回复文本。
   * @param reasoning 可选思考链文本（非空才写入 payload.reasoning）。
   * @param signature 可选思考块签名（Anthropic；非空才写入 payload.reasoningSignature）。
   * @returns 结构完整的 assistant 事件。
   */
  public assistant(
    sessionId: string,
    content: string,
    reasoning?: string,
    signature?: string,
  ): SessionEvent {
    const payload: Record<string, unknown> = { content };
    if (reasoning !== undefined && reasoning !== '') {
      payload['reasoning'] = reasoning;
    }
    if (signature !== undefined && signature !== '') {
      payload['reasoningSignature'] = signature;
    }
    return this.base(sessionId, 'assistant', payload);
  }

  /**
   * 构造一条推理事件。
   * @param sessionId 事件归属的会话 ID。
   * @param content 推理/思考过程文本。
   * @returns 结构完整的 reasoning 事件。
   */
  public reasoning(sessionId: string, content: string): SessionEvent {
    return this.base(sessionId, 'reasoning', { content });
  }

  /**
   * 构造一条工具调用事件。
   * @param sessionId 事件归属的会话 ID。
   * @param callId 调用 ID（与对应 tool_result 配对）。
   * @param name 被调用工具名。
   * @param args 工具入参（原始 JSON 对象）。
   * @param thoughtSignature 可选思考签名（Gemini，下一轮原样回传）。
   * @returns 结构完整的 tool_call 事件。
   */
  public toolCall(
    sessionId: string,
    callId: string,
    name: string,
    args: Record<string, unknown>,
    thoughtSignature?: string,
  ): SessionEvent {
    return this.base(sessionId, 'tool_call', {
      callId,
      name,
      args,
      ...(thoughtSignature !== undefined && thoughtSignature !== '' ? { thoughtSignature } : {}),
    });
  }

  /**
   * 构造一条工具结果事件（undefined 字段不写入，保证 JSON 往返一致）。
   *
   * R4/p03-2：`machine` 的 `exitCode`/`errorCode` 原样落 payload——metrics 依赖
   * `payload.exitCode` 把「命令跑完但非零退出」与「工具故障」分开（{@link ToolResultMachineFields}）。
   * @param sessionId 事件归属的会话 ID。
   * @param callId 对应 tool_call 的调用 ID（配对键）。
   * @param ok 工具是否执行成功。
   * @param output 成功时的输出文本（可选，undefined 不写入 payload）。
   * @param error 失败时的错误文本（可选，undefined 不写入 payload）。
   * @param files 工具产出的文件附件（可选，非空才写入 payload；见 ToolResult.files）。
   * @param machine 机读字段（可选：真实退出码 / 失败机读码；undefined 不写键）。
   * @returns 结构完整的 tool_result 事件。
   */
  public toolResult(
    sessionId: string,
    callId: string,
    ok: boolean,
    output?: string,
    error?: string,
    files?: readonly FileAttachment[],
    machine?: ToolResultMachineFields,
  ): SessionEvent {
    const payload: Record<string, unknown> = { callId, ok };
    if (output !== undefined) {
      payload['output'] = output;
    }
    if (error !== undefined) {
      payload['error'] = error;
    }
    if (files !== undefined && files.length > 0) {
      payload['files'] = files;
    }
    if (machine?.exitCode !== undefined) {
      payload['exitCode'] = machine.exitCode;
    }
    if (machine?.errorCode !== undefined) {
      payload['errorCode'] = machine.errorCode;
    }
    return this.base(sessionId, 'tool_result', payload);
  }

  /**
   * 构造一条系统事件（压缩点等内部说明）。
   * @param sessionId 事件归属的会话 ID。
   * @param content 系统说明文本（投影进模型上下文的 system 角色）。
   * @returns 结构完整的 system 事件。
   */
  public system(sessionId: string, content: string): SessionEvent {
    return this.base(sessionId, 'system', { content });
  }

  /**
   * 构造一条检查点回滚墓碑事件（2026-11-03，盘点 BLOCKER 修复）。
   *
   * 为什么不是 tool_result：`rollback` 执行成功意味着事件流已被截断到快照——
   * 本轮的 `assistant(tool_calls)` 前驱随之消失；若再落 tool_result 就会投影出
   * 悬空 tool 消息（厂商端点 HTTP 400）。墓碑是一条**自包含**的审计事件：
   * 「在 callId 上发生过一次回滚」不依赖任何前驱即可复核，
   * 也保证审计流没有看不见的步骤。
   * @param sessionId 事件归属的会话 ID。
   * @param callId 发起回滚的工具调用 ID。
   * @param ok 回滚是否成功。
   * @param note 投影给模型/审计的一句话说明（含目标检查点与事件数）。
   * @returns 结构完整的 rollback 事件。
   */
  public rollback(sessionId: string, callId: string, ok: boolean, note: string): SessionEvent {
    return this.base(sessionId, 'rollback', { callId, ok, note });
  }

  /**
   * 构造一条待办快照事件（`todo_write` 触发，UI 折叠用）。
   * @param sessionId 事件归属的会话 ID。
   * @param todos 当前全量待办列表（content + status）。
   * @returns 结构完整的 todo 事件。
   */
  public todo(
    sessionId: string,
    todos: readonly { content: string; status: TodoStatus }[],
  ): SessionEvent {
    return this.base(sessionId, 'todo', { todos });
  }

  /**
   * 构造一条计划态事件（`plan_write` / `plan_present` 触发）。
   * @param sessionId 事件归属的会话 ID。
   * @param plan 计划内容对象（结构由计划工具定义）。
   * @returns 结构完整的 plan 事件。
   */
  public plan(sessionId: string, plan: unknown): SessionEvent {
    return this.base(sessionId, 'plan', plan);
  }

  /**
   * 构造一条提问事件（`ask_user` 触发，记录模型向人抛出的问题）。
   * @param sessionId 事件归属的会话 ID。
   * @param questions 问题列表（结构由 ask_user 工具定义）。
   * @returns 结构完整的 question 事件。
   */
  public question(sessionId: string, questions: unknown): SessionEvent {
    return this.base(sessionId, 'question', { questions });
  }

  /**
   * 构造一条回合级变更事件（#M5，payload 为本回合 unified diff）。
   * @param sessionId 事件归属的会话 ID。
   * @param diff 本回合累积的 unified diff 文本。
   * @returns 结构完整的 turn_diff 事件。
   */
  public turnDiff(sessionId: string, diff: string): SessionEvent {
    return this.base(sessionId, 'turn_diff', { diff });
  }

  public turnVerification(sessionId: string, facts: Pick<TurnOutcome, 'verificationState'> & {
    readonly turnId?: string;
    readonly phase?: 'returned' | 'interrupted' | 'exception';
    readonly stopReason?: string;
    readonly changes?: readonly { path: string; before: string | null; after: string | null }[] | null;
    readonly schemaVersion: 1;
    readonly isolationPolicyVersion: string | null;
    readonly verification: NonNullable<TurnOutcome['verification']> | null;
    readonly review: NonNullable<TurnOutcome['review']> | null;
  }): SessionEvent {
    return this.base(sessionId, 'turn_verification', facts);
  }

  /**
   * 构造一条回合挂起事件（R1 一等 interrupt/resume）。
   *
   * R4/p01-2：挂起项类型引用 {@link PendingRequest}（单一真源），**原样透传**整个对象——
   * 旧实现端口/实现各自内联 7 字段形状，`continuation`（协议续跑现场）只能靠这一句
   * 结构赋值「顺手」活下来；任何重排字段的改动都会静默丢恢复现场。
   * @param sessionId 事件归属的会话 ID。
   * @param pendingRequests 全部挂起项（含 token/digest/续跑现场）。
   * @param reason 挂起原因（审批等待超时等）。
   * @returns 结构完整的 turn_interrupted 事件。
   */
  public turnInterrupted(
    sessionId: string,
    pendingRequests: readonly PendingRequest[],
    reason: string,
  ): SessionEvent {
    return this.base(sessionId, 'turn_interrupted', { pendingRequests, reason });
  }

  /**
   * 构造一条回合恢复事件（R1）：宿主注入 resume 命令后的审计锚。
   * @param sessionId 事件归属的会话 ID。
   * @param requestId 目标挂起请求 id。
   * @param action 恢复动作（approve/deny/override）。
   * @param overrideApplied override 时的新参数摘要（其余动作缺省）。
   * @returns 结构完整的 turn_resumed 事件。
   */
  public turnResumed(
    sessionId: string,
    requestId: string,
    action: string,
    overrideApplied?: Readonly<Record<string, unknown>> | undefined,
  ): SessionEvent {
    const payload: Record<string, unknown> = { requestId, action };
    if (action === 'override' && overrideApplied !== undefined) {
      payload['overrideApplied'] = true;
    }
    return this.base(sessionId, 'turn_resumed', payload);
  }

  /**
   * 构造一条模型用量事件（#S29 / live 跑分成本计量）；payload 透传 usage。
   * modelName 可选：带上后 UI 的 token 统计表可按真实模型名分组（缺省归入 unknown）。
   * context 可选：本次请求的上下文占用快照（实测），供 UI 容量面板读取——
   * 不传则 payload 无 context 字段，读取侧退回投影重算（标为估算）。
   * requestHash 可选：本步最后一次实际请求的 prompt 稳定哈希（R10/D1）——「回滚到检查点后
   * 下一次请求与当时那次等价」的可机检事实；不传则 payload 无该字段（旧存档/旧调用零变更）。
   * @param sessionId 事件归属的会话 ID。
   * @param usage 本次模型调用的 token 用量与成本计量。
   * @param modelName 产生该用量的模型名（缺省归入 unknown）。
   * @param context 可选的上下文占用快照（实测口径，供 UI 容量面板直读）。
   * @param requestHash 可选的请求 prompt 哈希（见 `ModelRequestFingerprint`）。
   * @returns 结构完整的 model 事件。
   */
  public model(
    sessionId: string,
    usage: ModelUsage | undefined,
    modelName?: string,
    context?: ModelContextSnapshot,
    requestHash?: string,
    timing?: import('../../contracts/ports/model/modelCallTiming.ts').ModelCallTiming,
  ): SessionEvent {
    const payload: Record<string, unknown> = { usage, model: modelName };
    if (timing !== undefined) payload['timing'] = timing;
    if (context !== undefined) {
      payload['context'] = context;
    }
    if (requestHash !== undefined && requestHash !== '') {
      payload['requestHash'] = requestHash;
    }
    return this.base(sessionId, 'model', payload);
  }

  /**
   * 构造会话元数据事件（新会话首条）：标记创建时的工作区，供 UI 按项目收纳会话。
   * 仅落日志与广播，上下文投影器不消费该类型（不进模型上下文）。
   * @param sessionId 事件归属的会话 ID。
   * @param workspace 创建会话时的工作区根目录。
   * @param model 创建会话时使用的模型名（可选；`mock` 用于把演示会话与真实会话分开）。
   * @param manifest 运行清单（可选；写入 payload.manifest）。
   * @returns 结构完整的 session_meta 事件。
   */
  public sessionMeta(
    sessionId: string,
    workspace: string,
    model?: string,
    manifest?: RunManifest,
  ): SessionEvent {
    const payload: Record<string, unknown> = { workspace };
    if (model !== undefined && model !== '') {
      payload['model'] = model;
    }
    if (manifest !== undefined) {
      payload['manifest'] = manifest;
    }
    return this.base(sessionId, 'session_meta', payload);
  }

  /**
   * 构造一条审计记录事件（AAT / Rule Provenance）。
   *
   * 不投影进模型上下文、不进检索索引；只作为 `AuditRecorder` 的链上条目，
   * 供审计导出/复核消费。
   * @param sessionId 事件归属的会话 ID。
   * @param payload 审计载荷（记录 + prevHash + hash）。
   * @returns 结构完整的 audit 事件。
   */
  public audit(sessionId: string, payload: AuditEventPayload): SessionEvent {
    return this.base(sessionId, 'audit', payload);
  }

  /**
   * 构造一条校准单元 sidecar 事件（M47）。
   *
   * 不投影进模型上下文；只供 AAT 导出/离线复核解析快照单元。
   * @param sessionId 事件归属的会话 ID。
   * @param payload 全量/增量单元证据。
   * @returns 结构完整的 calibration_units 事件。
   */
  public calibrationUnits(
    sessionId: string,
    payload: CalibrationUnitsEvidence,
  ): SessionEvent {
    return this.base(sessionId, 'calibration_units', payload);
  }

  /**
   * 构造事件基座。
   * @param sessionId 事件归属的会话 ID。
   * @param type 事件类型（SessionEvent 联合类型的成员名）。
   * @param payload 事件负载（各类型自定义结构）。
   * @returns 带唯一 ID 与 ISO 时间戳的完整会话事件。
   */
  private base(sessionId: string, type: SessionEvent['type'], payload: unknown): SessionEvent {
    return {
      id: this.ids.next(),
      type,
      sessionId,
      timestamp: new Date().toISOString(),
      payload,
    };
  }
}
