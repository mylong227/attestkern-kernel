import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { A2aTask } from '../../contracts/ports/a2aTask.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import type { A2aCallContext } from './a2aTaskService/a2aCallContext.ts';
import { A2aRpcError } from './a2aRpcError.ts';

/** 将 A2A 任务状态机连接到真实 AgentPort；所有工具执行仍由内核门禁负责。 */
export class A2aTaskService {
  private readonly tasks = new Map<string, { task: A2aTask; tenant: string; run?: Promise<void> }>();
  private closed = false;
  private static readonly messageShape = Shape.objectOf({
    messageId: Shape.matching(/\S/), role: Shape.literal('ROLE_USER'),
    taskId: Shape.optional(Shape.isString), contextId: Shape.optional(Shape.isString),
    parts: Shape.arrayOf(Shape.objectOf({ text: Shape.optional(Shape.isString), data: Shape.optional(Shape.isObject) })),
  });
  private static readonly resumeShape = Shape.arrayOf(Shape.objectOf({
    requestId: Shape.isString, resumeToken: Shape.isString, action: Shape.literal('approve', 'deny', 'override'), overrideArgs: Shape.optional(Shape.isObject),
  }));

  /**
   * @param agent 真实执行端口。@param maxTasks 本服务的任务容量。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：ID 生成经此注入。
   */
  public constructor(
    private readonly agent: AgentPort,
    private readonly maxTasks: number,
    private readonly host: HostFacade,
  ) {}

  /** @param method 标准方法。@param params 业务参数。@param context 已鉴权租户与断连信号。@returns 标准协议结果。 */
  public async call(method: string, params: Record<string, unknown>, context: A2aCallContext): Promise<unknown> {
    if (this.closed) throw new A2aRpcError(-32603, 'A2A 服务已关闭');
    if (method === 'SendMessage') return this.send(params, context);
    if (method === 'ListTasks') return this.list(params, context.tenant);
    if (method === 'GetTask' || method === 'CancelTask') {
      if (!Shape.objectOf({ id: Shape.isString, historyLength: Shape.optional(Shape.isNonNegativeInt) })(params)) throw new A2aRpcError(-32602, '任务 id/historyLength 非法');
      const entry = this.entry(params.id, context.tenant);
      if (method === 'CancelTask') {
        if (!['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'].includes(entry.task.status.state)) throw new A2aRpcError(-32002, '任务已结束，不能取消');
        this.cancelRun(entry);
      }
      return this.snapshot(entry.task, params['historyLength']);
    }
    if (method.includes('PushNotification')) throw new A2aRpcError(-32003, '未声明 pushNotifications 能力');
    throw new A2aRpcError(-32004, '未声明该可选能力');
  }

  /** 关闭协议入口并取消本服务仍在运行的会话。 */
  public close(): void {
    this.closed = true;
    for (const entry of this.tasks.values()) {
      if (entry.run !== undefined) this.agent.cancelCurrentRun('user', entry.task.id);
    }
    this.tasks.clear();
  }

  private async send(params: Record<string, unknown>, context: A2aCallContext): Promise<unknown> {
    const message = params['message'];
    if (!A2aTaskService.messageShape(message) || message.parts.length === 0) throw new A2aRpcError(-32602, 'message 必须为 A2A 1.0 用户消息');
    if (message.parts.some((part) => (part.text === undefined) === (part.data === undefined))) throw new A2aRpcError(-32005, '仅支持 text 或 data part');
    const configuration = params['configuration'];
    if (!Shape.optional(Shape.objectOf({ returnImmediately: Shape.optional(Shape.isBoolean), historyLength: Shape.optional(Shape.isNonNegativeInt) }))(configuration)) throw new A2aRpcError(-32602, 'configuration 非法');
    const previous = message.taskId === undefined ? undefined : this.entry(message.taskId, context.tenant);
    if (previous !== undefined && previous.task.status.state !== 'TASK_STATE_INPUT_REQUIRED') throw new A2aRpcError(-32004, '仅等待输入的任务可续跑');
    if (previous !== undefined && message.contextId !== undefined && message.contextId !== previous.task.contextId) throw new A2aRpcError(-32602, 'contextId 与任务不匹配');
    const text = message.parts.flatMap((part) => part.text === undefined ? [] : [part.text]).join('\n');
    const data = message.parts.find((part) => part.data !== undefined)?.data;
    const commands = data?.['resumeCommands'];
    if (previous !== undefined && !A2aTaskService.resumeShape(commands)) throw new A2aRpcError(-32602, '等待输入的任务需要 data.resumeCommands');
    if (previous === undefined && (text.trim() === '' || data !== undefined)) throw new A2aRpcError(-32005, '新任务需要 text，data 仅用于恢复裁决');
    if (previous === undefined && this.tasks.size >= this.maxTasks) {
      // 容量自愈：终态任务仅供查询，不占运行容量；先摘除最早入表的终态任务再判定。
      const terminal = [...this.tasks.entries()].find(([, entry]) => A2aTaskService.isTerminal(entry.task.status.state));
      if (terminal !== undefined) this.tasks.delete(terminal[0]);
      if (this.tasks.size >= this.maxTasks) throw new A2aRpcError(-32603, 'A2A 任务容量已满');
    }
    const id = previous?.task.id ?? this.host.ids.next('a2a');
    const task: A2aTask = {
      id, contextId: previous?.task.contextId ?? message.contextId ?? this.host.ids.next('ctx'),
      status: this.status('TASK_STATE_WORKING'), history: [...(previous?.task.history ?? []), message],
    };
    const entry: { task: A2aTask; tenant: string; run?: Promise<void> } = { task, tenant: context.tenant };
    this.tasks.set(id, entry);
    const run = previous === undefined ? this.agent.runTask(text, undefined, undefined, id) : this.agent.resumeSuspended(id, commands as ResumeCommand[]);
    entry.run = run.then((result) => { if (entry.task.status.state !== 'TASK_STATE_CANCELED') entry.task = this.finished(entry.task, result); }, (error: unknown) => {
      if (this.closed || this.tasks.get(id) !== entry || entry.task.status.state === 'TASK_STATE_CANCELED') return;
      // 只回滚仍归本次恢复持有的现场；取消、关闭及回收后的迟到结果不能重建任务。
      entry.task = previous === undefined
        ? { ...entry.task, status: this.status('TASK_STATE_FAILED', String(error)) }
        : { ...previous.task, status: this.status('TASK_STATE_INPUT_REQUIRED'), metadata: { ...previous.task.metadata, resumeError: String(error) } };
    }).finally(() => { delete entry.run; });
    // 2026-12-12 CR5/p26-3：客户端断连必须把 run 转 CANCELED（旧实现让回合跑满、烧 token、
    // 按真实副作用记账，结束后再向已销毁的 response 写 200）。信号在 run 建立后即绑定，
    // 因此「断连发生在 await 之前」也会被 catch（见 bindDisconnect）。
    this.bindDisconnect(entry, context.signal);
    if (configuration?.returnImmediately !== true) await entry.run;
    return { task: this.snapshot(entry.task, configuration?.['historyLength']) };
  }

  /**
   * 把客户端断连信号绑到任务上：中止即取消内核 run 并把任务转 CANCELED。
   * @param entry 任务条目。
   * @param signal 断连信号（缺省 = 不跟踪）。
   * @returns 无返回值。
   */
  private bindDisconnect(entry: { task: A2aTask; run?: Promise<void> }, signal: AbortSignal | undefined): void {
    if (signal === undefined) return;
    if (signal.aborted) {
      this.cancelRun(entry);
      return;
    }
    signal.addEventListener('abort', () => this.cancelRun(entry), { once: true });
  }

  /**
   * 取消一个任务的内核 run 并置 CANCELED（CancelTask 与断连共用一条路径）。
   * @param entry 任务条目。
   * @returns 无返回值。
   */
  private cancelRun(entry: { task: A2aTask; run?: Promise<void> }): void {
    if (entry.task.status.state === 'TASK_STATE_CANCELED') return;
    if (!['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'].includes(entry.task.status.state)) return;
    this.agent.cancelCurrentRun('user', entry.task.id);
    entry.task = { ...entry.task, status: this.status('TASK_STATE_CANCELED') };
  }

  private finished(task: A2aTask, result: AgentResult): A2aTask {
    const message = { messageId: this.host.ids.next('msg'), role: 'ROLE_AGENT', taskId: task.id, contextId: task.contextId, parts: [{ text: result.finalText ?? '' }] };
    const state = result.interrupted && result.persisted !== false ? 'TASK_STATE_INPUT_REQUIRED'
      : WorkflowCompletion.isIncomplete(result) ? 'TASK_STATE_FAILED' : 'TASK_STATE_COMPLETED';
    return { ...task, status: this.status(state), history: [...task.history, message],
      artifacts: result.finalText === undefined ? [] : [{ artifactId: this.host.ids.next('artifact'), parts: [{ text: result.finalText }] }],
      metadata: { sessionId: result.sessionId, persisted: result.persisted, pendingRequests: state === 'TASK_STATE_INPUT_REQUIRED' ? result.pendingRequests ?? [] : [], stopReason: result.stopReason },
    };
  }

  private entry(id: string, tenant: string): { task: A2aTask; tenant: string; run?: Promise<void> } {
    const entry = this.tasks.get(id);
    if (entry === undefined || entry.tenant !== tenant) throw new A2aRpcError(-32001, '任务不存在');
    return entry;
  }

  private list(params: Record<string, unknown>, tenant: string): unknown {
    const shape = Shape.objectOf({ contextId: Shape.optional(Shape.isString), status: Shape.optional(Shape.isString), pageSize: Shape.optional(Shape.isNonNegativeInt), pageToken: Shape.optional(Shape.matching(/^\d+$/)), historyLength: Shape.optional(Shape.isNonNegativeInt) });
    if (!shape(params) || params.pageSize === 0 || (params.pageSize ?? 50) > 100) throw new A2aRpcError(-32602, '分页参数非法');
    const tasks = [...this.tasks.values()].filter((entry) => entry.tenant === tenant && (params.contextId === undefined || entry.task.contextId === params.contextId) && (params.status === undefined || entry.task.status.state === params.status));
    const offset = Number(params.pageToken ?? '0'); const size = params.pageSize ?? 50;
    return { tasks: tasks.slice(offset, offset + size).map((entry) => this.snapshot(entry.task, params.historyLength)), totalSize: tasks.length, pageSize: size, nextPageToken: offset + size < tasks.length ? String(offset + size) : '' };
  }

  private snapshot(task: A2aTask, historyLength?: unknown): A2aTask {
    if (historyLength !== undefined && !Shape.isNonNegativeInt(historyLength)) throw new A2aRpcError(-32602, 'historyLength 必须为非负整数');
    return structuredClone({ ...task, history: historyLength === undefined ? task.history : historyLength === 0 ? [] : task.history.slice(-Number(historyLength)) });
  }

  private status(state: string, text?: string): A2aTask['status'] {
    return { state, timestamp: new Date().toISOString(), ...(text === undefined ? {} : { message: { messageId: this.host.ids.next('msg'), role: 'ROLE_AGENT', parts: [{ text }] } }) };
  }

  /** 终态判定：完成/失败/取消的任务不再运行，可被容量回收。 */
  private static isTerminal(state: string): boolean {
    return state === 'TASK_STATE_COMPLETED' || state === 'TASK_STATE_FAILED' || state === 'TASK_STATE_CANCELED';
  }
}
