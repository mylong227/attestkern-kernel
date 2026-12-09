import type { McpTaskRecord, McpTaskStatus } from '../../contracts/ports/mcp/mcpTaskPort.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';
import { PendingRequestFactory, StepCancellation } from '../../kernel/protocolsSupport.ts';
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
   * @throws OmniError(MCP_TIMEOUT) 超过 maxWaitMs；abort 时带原因拒。
   */
  public static async waitForTerminal(
    primitives: {
      get(taskId: string): Promise<McpTaskRecord | undefined>;
      update?(taskId: string, inputResponses: unknown): Promise<McpTaskRecord | undefined>;
      onInputRequired?(requests: Readonly<Record<string, unknown>>): Promise<unknown>;
    },
    taskId: string,
    options: McpTaskLoopOptions = {},
  ): Promise<McpTaskRecord> {
    const maxWaitMs = options.maxWaitMs ?? McpTaskLoop.DEFAULT_MAX_WAIT_MS;
    const minPollMs = options.minPollMs ?? McpTaskLoop.DEFAULT_MIN_POLL_MS;
    const deadline = Date.now() + maxWaitMs;
    // Web 规范：无参 abort() 的 reason 是 AbortError DOMException（恒非 undefined），
    // `reason ?? 'aborted'` 的右支不可达——直接 String(reason)，文案恒可读。
    const abortedNow = (): string | undefined =>
      options.signal !== undefined && options.signal.aborted
        ? String(options.signal.reason)
        : undefined;
    const cancelled = (where: string): OmniError =>
      new OmniError(ErrorCode.UNKNOWN, `MCP 任务轮询被取消（${where}）: ${String(abortedNow())}`);
    const wait = <T>(pending: Promise<T>): Promise<T> => StepCancellation.wait(pending, options.signal, () => cancelled('await'));
    if (abortedNow() !== undefined) throw cancelled('entry');
    let task = await wait(McpTaskLoop.require(primitives.get, taskId));
    while (!McpTaskLoop.isTerminal(task.status)) {
      if (abortedNow() !== undefined) throw cancelled('poll');
      if (Date.now() > deadline) {
        throw new OmniError(ErrorCode.TIMEOUT, `MCP 任务等待超限（taskId=${taskId}，maxWaitMs=${String(maxWaitMs)}）`);
      }
      if (task.status === 'input_required' && primitives.update !== undefined && (primitives.onInputRequired !== undefined || options.onPendingRequest !== undefined)) {
        const requests = task.inputRequests ?? {};
        const pending = PendingRequestFactory.approval({ requestId: taskId, toolName: 'tasks/update', target: taskId, args: requests, kind: 'task_input' });
        const command = await wait(Promise.resolve(options.onPendingRequest?.(pending)));
        if (options.onPendingRequest !== undefined && command === undefined) throw new OmniError(ErrorCode.RESUME_INVALID, 'task_input 缺少恢复命令');
        if (command !== undefined) {
          if (command.requestId !== pending.requestId) throw new OmniError(ErrorCode.RESUME_INVALID, 'task_input requestId 不匹配');
          PendingRequestFactory.assertResumeMatches(pending, command);
          if (command.action !== 'override') throw new OmniError(ErrorCode.RESUME_INVALID, 'task_input 必须以 overrideArgs 提交响应');
        }
        const responses = command?.overrideArgs ?? await wait(Promise.resolve(primitives.onInputRequired?.(requests)));
        const updated = await wait(primitives.update(taskId, responses));
        // update 返回 undefined（快照非法/任务瞬失）时保留上一次快照继续轮询；
        // get 侧推进由 require() 拉取最新快照承担——这里补一次轮询拉新，防死循环。
        if (updated !== undefined) {
          task = updated;
        } else {
          await McpTaskLoop.sleep(Math.max(deadline - Date.now(), 1), options.signal);
          task = await wait(McpTaskLoop.require(primitives.get, taskId));
        }
      } else {
        const pollMs = Math.max(task.pollIntervalMs ?? minPollMs, minPollMs);
        await McpTaskLoop.sleep(Math.min(pollMs, Math.max(deadline - Date.now(), 1)), options.signal);
        task = await wait(McpTaskLoop.require(primitives.get, taskId));
      }
    }
    return task;
  }

  /** 终态判定：completed/failed/cancelled。 */
  public static isTerminal(status: McpTaskStatus): boolean {
    return status === 'completed' || status === 'failed' || status === 'cancelled';
  }

  /** 睡眠（abort 即抛）。 */
  private static sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        // reason 恒有值（DOMException 或用户传入）——见 waitForTerminal 注记。
        reject(new OmniError(ErrorCode.UNKNOWN, `MCP 任务轮询被取消: ${String(signal?.reason)}`));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** 单次 get，任务缺失即 fail-closed。 */
  private static async require(
    get: (taskId: string) => Promise<McpTaskRecord | undefined>,
    taskId: string,
  ): Promise<McpTaskRecord> {
    const task = await get(taskId);
    if (task === undefined) {
      throw new OmniError(ErrorCode.NOT_FOUND, `MCP 任务不存在或快照非法（taskId=${taskId}）`);
    }
    return task;
  }
}
