import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { A2aTask } from '../../contracts/ports/a2a-task.ts';
import { Id, Shape } from '../../kernel/protocolsSupport.ts';
import { A2aRpcError } from './a2a-rpc-error.ts';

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

  /** @param agent 真实执行端口。@param maxTasks 本服务的任务容量。 */
  public constructor(private readonly agent: AgentPort, private readonly maxTasks: number) {}

  /** @param method 标准方法。@param params 业务参数。@param tenant 已鉴权租户。@returns 标准协议结果。 */
  public async call(method: string, params: Record<string, unknown>, tenant: string): Promise<unknown> {
    if (this.closed) throw new A2aRpcError(-32603, 'A2A 服务已关闭');
    if (method === 'SendMessage') return this.send(params, tenant);
    if (method === 'ListTasks') return this.list(params, tenant);
    if (method === 'GetTask' || method === 'CancelTask') {
      if (!Shape.objectOf({ id: Shape.isString, historyLength: Shape.optional(Shape.isNonNegativeInt) })(params)) throw new A2aRpcError(-32602, '任务 id/historyLength 非法');
      const entry = this.entry(params.id, tenant);
      if (method === 'CancelTask') {
        if (!['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'].includes(entry.task.status.state)) throw new A2aRpcError(-32002, '任务已结束，不能取消');
        this.agent.cancelCurrentRun('user', entry.task.id);
        entry.task = { ...entry.task, status: A2aTaskService.status('TASK_STATE_CANCELED') };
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

  private async send(params: Record<string, unknown>, tenant: string): Promise<unknown> {
    const message = params['message'];
    if (!A2aTaskService.messageShape(message) || message.parts.length === 0) throw new A2aRpcError(-32602, 'message 必须为 A2A 1.0 用户消息');
    if (message.parts.some((part) => (part.text === undefined) === (part.data === undefined))) throw new A2aRpcError(-32005, '仅支持 text 或 data part');
    const configuration = params['configuration'];
    if (!Shape.optional(Shape.objectOf({ returnImmediately: Shape.optional(Shape.isBoolean), historyLength: Shape.optional(Shape.isNonNegativeInt) }))(configuration)) throw new A2aRpcError(-32602, 'configuration 非法');
    const previous = message.taskId === undefined ? undefined : this.entry(message.taskId, tenant);
    if (previous !== undefined && previous.task.status.state !== 'TASK_STATE_INPUT_REQUIRED') throw new A2aRpcError(-32004, '仅等待输入的任务可续跑');
    if (previous !== undefined && message.contextId !== undefined && message.contextId !== previous.task.contextId) throw new A2aRpcError(-32602, 'contextId 与任务不匹配');
    if (previous === undefined && this.tasks.size >= this.maxTasks) {
      // 容量自愈：终态任务仅供查询，不占运行容量；先摘除最早入表的终态任务再判定。
      const terminal = [...this.tasks.entries()].find(([, entry]) => A2aTaskService.isTerminal(entry.task.status.state));
      if (terminal !== undefined) this.tasks.delete(terminal[0]);
      if (this.tasks.size >= this.maxTasks) throw new A2aRpcError(-32603, 'A2A 任务容量已满');
    }
    const id = previous?.task.id ?? Id.id('a2a');
    const task: A2aTask = {
      id, contextId: previous?.task.contextId ?? message.contextId ?? Id.id('ctx'),
      status: A2aTaskService.status('TASK_STATE_WORKING'), history: [...(previous?.task.history ?? []), message],
    };
    const entry: { task: A2aTask; tenant: string; run?: Promise<void> } = { task, tenant };
    const text = message.parts.flatMap((part) => part.text === undefined ? [] : [part.text]).join('\n');
    const data = message.parts.find((part) => part.data !== undefined)?.data;
    const commands = data?.['resumeCommands'];
    if (previous !== undefined && !A2aTaskService.resumeShape(commands)) throw new A2aRpcError(-32602, '等待输入的任务需要 data.resumeCommands');
    if (previous === undefined && (text.trim() === '' || data !== undefined)) throw new A2aRpcError(-32005, '新任务需要 text，data 仅用于恢复裁决');
    this.tasks.set(id, entry);
    const run = previous === undefined ? this.agent.runTask(text, undefined, undefined, id) : this.agent.resumeSuspended(id, commands as ResumeCommand[]);
    entry.run = run.then((result) => { if (entry.task.status.state !== 'TASK_STATE_CANCELED') entry.task = this.finished(entry.task, result); }, (error: unknown) => {
      if (previous !== undefined) {
        // 恢复失败回滚到挂起现场：错误写回 map 持有的 previous，保证 GetTask 可见 resumeError。
        const reverted: { task: A2aTask; tenant: string; run?: Promise<void> } = { task: { ...previous.task, status: A2aTaskService.status('TASK_STATE_INPUT_REQUIRED'), metadata: { ...previous.task.metadata, resumeError: String(error) } }, tenant: previous.tenant };
        this.tasks.set(id, reverted);
        entry.task = reverted.task;
        return;
      }
      if (entry.task.status.state !== 'TASK_STATE_CANCELED') entry.task = { ...entry.task, status: A2aTaskService.status('TASK_STATE_FAILED', String(error)) };
    }).finally(() => { delete entry.run; });
    if (configuration?.returnImmediately !== true) await entry.run;
    return { task: this.snapshot(entry.task, configuration?.['historyLength']) };
  }

  private finished(task: A2aTask, result: AgentResult): A2aTask {
    const message = { messageId: Id.id('msg'), role: 'ROLE_AGENT', taskId: task.id, contextId: task.contextId, parts: [{ text: result.finalText ?? '' }] };
    const state = result.interrupted === true ? 'TASK_STATE_INPUT_REQUIRED' : result.truncated === true || result.aborted === true || result.persisted === false ? 'TASK_STATE_FAILED' : 'TASK_STATE_COMPLETED';
    return { ...task, status: A2aTaskService.status(state), history: [...task.history, message],
      artifacts: result.finalText === undefined ? [] : [{ artifactId: Id.id('artifact'), parts: [{ text: result.finalText }] }],
      metadata: { sessionId: result.sessionId, pendingRequests: result.pendingRequests ?? [], stopReason: result.stopReason },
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

  private static status(state: string, text?: string): A2aTask['status'] {
    return { state, timestamp: new Date().toISOString(), ...(text === undefined ? {} : { message: { messageId: Id.id('msg'), role: 'ROLE_AGENT', parts: [{ text }] } }) };
  }

  /** 终态判定：完成/失败/取消的任务不再运行，可被容量回收。 */
  private static isTerminal(state: string): boolean {
    return state === 'TASK_STATE_COMPLETED' || state === 'TASK_STATE_FAILED' || state === 'TASK_STATE_CANCELED';
  }
}
