import type { McpTaskRecord, McpTaskStatus } from '../../contracts/ports/mcp/mcpTaskPort.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { CancelledError } from '../../foundation/cancelledError.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import type { McpTaskLoopOptions } from "./mcpTaskLoop/mcpTaskLoopOptions.ts";
export type { McpTaskLoopOptions } from "./mcpTaskLoop/mcpTaskLoopOptions.ts";

/**
 * MCP Tasks 客户端驱动循环（R4'：`resultType:"task"` 后的 `tasks/get` 轮询 +
 * `input_required` 时 `tasks/update` 回填 + `tasks/cancel`）。
 *
 * 单一实现：轮询节奏（pollIntervalMs 下限夹取）、终态判定、取消传播收在这里；
 * `McpStatelessClient` 只保留单次 get/update/call 原语，不再各写循环。
 */
export class McpTaskLoop {
  /** 缺省最大等待：10 分钟。 */
  public static readonly DEFAULT_MAX_WAIT_MS = 600_000;
  /** 缺省轮询下限：500ms。 */
  public static readonly DEFAULT_MIN_POLL_MS = 500;

  // 纯静态类：禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 等待任务到终态（completed/failed/cancelled）；`input_required` 且提供回填器时
   * 先回填再继续等。
   * @param primitives 任务原语（get/update 由客户端透传）。
   * @param taskId 任务 id。
   * @param options 节奏/上限/取消。
   * @returns 终态任务快照。
   * @throws AttestError(MCP_TIMEOUT) 超过 maxWaitMs；abort 时带原因拒。
   */
  public static async waitForTerminal(
    primitives: {
      get(taskId: string, signal?: AbortSignal): Promise<McpTaskRecord | undefined>;
      update?(taskId: string, inputResponses: unknown, signal?: AbortSignal): Promise<McpTaskRecord | undefined>;
      onInputRequired?(requests: Readonly<Record<string, unknown>>): Promise<unknown>;
    },
    taskId: string,
    options: McpTaskLoopOptions = {},
  ): Promise<McpTaskRecord> {
    const maxWaitMs = options.maxWaitMs ?? McpTaskLoop.DEFAULT_MAX_WAIT_MS;
    if (!Number.isFinite(maxWaitMs) || maxWaitMs < 0 || maxWaitMs > 2_147_483_647) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP maxWaitMs 超出计时器范围');
    const minPollMs = options.minPollMs ?? McpTaskLoop.DEFAULT_MIN_POLL_MS;
    if (!Number.isFinite(minPollMs) || minPollMs < 0 || minPollMs > 2_147_483_647) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP minPollMs 超出计时器范围');
    const timeout = new AbortController();
    const signal = AbortSignal.any([timeout.signal, ...(options.signal === undefined ? [] : [options.signal])]);
    const timer = setTimeout(() => timeout.abort(new AttestError(ErrorCode.TIMEOUT, `MCP 任务等待超限（taskId=${taskId}）`)), maxWaitMs);
    try {
      return await McpTaskLoop.poll(primitives, taskId, { ...options, signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /** 轮询状态；所有异步边界共用调用方取消与最大等待信号。 */
  private static async poll(
    primitives: Parameters<typeof McpTaskLoop.waitForTerminal>[0],
    taskId: string,
    options: McpTaskLoopOptions & { readonly signal: AbortSignal },
  ): Promise<McpTaskRecord> {
    const maxWaitMs = options.maxWaitMs ?? McpTaskLoop.DEFAULT_MAX_WAIT_MS;
    const minPollMs = options.minPollMs ?? McpTaskLoop.DEFAULT_MIN_POLL_MS;
    const signal = options.signal;
    const deadline = Date.now() + maxWaitMs;
    // Web 规范：无参 abort() 的 reason 是 AbortError DOMException（恒非 undefined），
    // `reason ?? 'aborted'` 的右支不可达——直接 String(reason)，文案恒可读。
    const abortedNow = (): string | undefined =>
      signal.aborted
        ? String(signal.reason)
        : undefined;
    const cancelled = (): Error => McpTaskLoop.cancellation(signal);
    const wait = <T>(pending: Promise<T>): Promise<T> =>
      StepCancellation.wait(pending, signal, () => cancelled()).catch((error: unknown) => {
        if (signal.aborted) throw cancelled();
        throw error;
      });
    if (abortedNow() !== undefined) throw cancelled();
    const answered = new Set<string>();
    let task = await wait(McpTaskLoop.require(primitives.get, taskId, signal));
    while (!McpTaskLoop.isTerminal(task.status)) {
      if (abortedNow() !== undefined) throw cancelled();
      if (Date.now() > deadline) {
        throw new AttestError(ErrorCode.TIMEOUT, `MCP 任务等待超限（taskId=${taskId}，maxWaitMs=${String(maxWaitMs)}）`);
      }
      const requests = Object.fromEntries(Object.entries(task.inputRequests ?? {}).filter(([key]) => !answered.has(key)));
      if (task.status === 'input_required' && primitives.update !== undefined && (primitives.onInputRequired !== undefined || options.onPendingRequest !== undefined) && (answered.size === 0 || Object.keys(requests).length > 0)) {
        // 只有内核 R1 挂起路径（onPendingRequest）才需要 host.pending 构造挂起请求；
        // 独立客户端的 onInputRequired 直接回答，不产生挂起请求，不能强制要求该端口。
        let command: ResumeCommand | undefined;
        if (options.onPendingRequest !== undefined) {
          if (options.pending === undefined) throw new AttestError(ErrorCode.NOT_CONFIGURED, 'MCP task 挂起需要宿主挂起请求端口（host.pending）');
          const pending = options.pending.approval({ requestId: taskId, toolName: 'tasks/update', target: taskId, args: requests, kind: 'task_input' });
          command = await wait(Promise.resolve(options.onPendingRequest(pending)));
          if (command === undefined) throw new AttestError(ErrorCode.RESUME_INVALID, 'task_input 缺少恢复命令');
          if (command.requestId !== pending.requestId) throw new AttestError(ErrorCode.RESUME_INVALID, 'task_input requestId 不匹配');
          options.pending.assertResumeMatches(pending, command);
          if (command.action !== 'override') throw new AttestError(ErrorCode.RESUME_INVALID, 'task_input 必须以 overrideArgs 提交响应');
        }
        const responses = command?.overrideArgs ?? await wait(Promise.resolve(primitives.onInputRequired?.(requests)));
        const updated = await wait(primitives.update(taskId, responses, signal));
        if (Shape.isObject(responses)) for (const key of Object.keys(responses)) answered.add(key);
        // 官方 update 可只返回空确认；继续按轮询间隔取状态，不重复提交已回答的键。
        // 边界：服务端对同一 key 重发「内容变化」的输入请求也会被压制（防重复提交优先），
        // 此类任务只能等到 TIMEOUT——server 改输入内容应换 requestId。
        if (updated !== undefined) {
          task = updated;
        } else {
          const pollMs = Math.max(task.pollIntervalMs ?? minPollMs, minPollMs);
          await McpTaskLoop.sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 1)), signal);
          task = await wait(McpTaskLoop.require(primitives.get, taskId, signal));
        }
      } else {
        const pollMs = Math.max(task.pollIntervalMs ?? minPollMs, minPollMs);
        await McpTaskLoop.sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 1)), signal);
        task = await wait(McpTaskLoop.require(primitives.get, taskId, signal));
      }
    }
    return task;
  }

  /** 终态判定：completed/failed/cancelled。 */
  public static isTerminal(status: McpTaskStatus): boolean {
    return status === 'completed' || status === 'failed' || status === 'cancelled';
  }

  /** @param value 远端任务快照。@returns 校验后的记录；非法状态不进入轮询。 */
  public static recordOf(value: unknown): McpTaskRecord | undefined {
    const shape = Shape.objectOf({ taskId: Shape.matching(/\S/), status: Shape.literal('working', 'input_required', 'completed', 'failed', 'cancelled'), statusMessage: Shape.optional(Shape.isString), ttlMs: Shape.optional(Shape.isNonNegativeInt), pollIntervalMs: Shape.optional(Shape.isNonNegativeInt), error: Shape.optional(Shape.objectOf({ code: Shape.isNumber, message: Shape.isString })), inputRequests: Shape.optional(Shape.isObject) });
    return shape(value) ? value : undefined;
  }

  /** 睡眠（abort 即抛）。 */
  private static sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(McpTaskLoop.cancellation(signal));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        // reason 恒有值（DOMException 或用户传入）——见 waitForTerminal 注记。
        reject(McpTaskLoop.cancellation(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private static cancellation(signal: AbortSignal): Error {
    return signal.reason instanceof AttestError ? signal.reason : new CancelledError(CancelledError.reasonOf(signal));
  }

  /** 单次 get，任务缺失即 fail-closed。 */
  private static async require(
    get: (taskId: string, signal?: AbortSignal) => Promise<McpTaskRecord | undefined>,
    taskId: string,
    signal: AbortSignal | undefined,
  ): Promise<McpTaskRecord> {
    const task = await get(taskId, signal);
    if (task === undefined) {
      throw new AttestError(ErrorCode.NOT_FOUND, `MCP 任务不存在或快照非法（taskId=${taskId}）`);
    }
    return task;
  }
}
