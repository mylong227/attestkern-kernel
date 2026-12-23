import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { EventPort } from '../../../../contracts/ports/runtime/eventPort.ts';
import type { TodoItem } from '../../../../contracts/ports/runtime/todo/todoItem.ts';
import type { TodoPort } from '../../../../contracts/ports/runtime/todo/todoPort.ts';
import type { TodoStatus } from '../../../../contracts/ports/runtime/todo/todoStatus.ts';
import type { EventFactoryPort } from '../../../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

const STATUSES: readonly TodoStatus[] = ['pending', 'in_progress', 'completed'];

/**
 * @beta
 * `todo_write`：全量替换待办列表（last-write-wins），并广播 `todo` 事件。
 * `会话级待办快照` 的 `todo/write`。
 */
export class TodoWriteTool {
  /**
   * 工具定义：todo_write 工具的名称、描述与参数 schema。
   * 全量替换待办列表（last-write-wins）并广播 todo 事件，用于长任务进度可控。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.todoWrite,
    description: ToolTexts.description(TOOL_NAMES.todoWrite),
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description:
            ToolTexts.parameter(TOOL_NAMES.todoWrite, 'todos'),
          items: {
            type: 'object',
            properties: {
              content: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.todoWrite, 'todos.items.content') },
              status: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.todoWrite, 'todos.items.status') },
              id: {
                type: 'string',
                description: ToolTexts.parameter(TOOL_NAMES.todoWrite, 'todos.items.id'),
              },
              dependsOn: {
                type: 'array',
                items: { type: 'string' },
                description: ToolTexts.parameter(TOOL_NAMES.todoWrite, 'todos.items.dependsOn'),
              },
            },
          },
        },
      },
      required: ['todos'],
    },
  };

  public constructor(
    private readonly port: TodoPort,
    private readonly events: EventPort | undefined,
    private readonly eventFactory: EventFactoryPort,
  ) {}

  /** 单次待办上限：防止模型把上百条噪声塞进 UI/上下文（超出即拒绝，而不是静默截断）。 */
  private static readonly MAX_ITEMS = 20;

  /** 依赖 id 的合法形状（与工具名同一口径，避免 UI/图存储注入）。 */
  private static readonly ID_PATTERN = /^[a-z][a-z0-9_-]*$/u;

  /**
   * 校验 id 唯一性、依赖存在性与无环性（Kahn 拓扑）。
   * @param items 待写入的完整待办。
   * @returns 错误文本；合法时为 null。
   */
  private static validateGraph(items: readonly TodoItem[]): string | null {
    const ids = new Set<string>();
    for (const item of items) {
      if (item.id === undefined) continue;
      if (ids.has(item.id)) {
        return `待办 id 重复: ${String(item.id)}`;
      }
      ids.add(item.id);
    }
    const indegree = new Map<string, number>();
    const adjacency = new Map<string, string[]>();
    for (const id of ids) {
      indegree.set(id, 0);
      adjacency.set(id, []);
    }
    for (const item of items) {
      if (item.id === undefined || item.dependsOn === undefined) continue;
      for (const dep of item.dependsOn) {
        if (!ids.has(dep)) {
          return `待办 ${String(item.id)} 依赖了不存在的 id: ${String(dep)}`;
        }
        if (dep === item.id) {
          return `待办 ${String(item.id)} 不能依赖自身`;
        }
        adjacency.get(dep)?.push(item.id);
        // indegree 的每个 id 都在上方按 ids 初始化，get 必命中。
        /* v8 ignore next 1 */
        indegree.set(item.id, (indegree.get(item.id) ?? 0) + 1);
      }
    }
    /* v8 ignore next 1 */
    const queue = [...ids].filter((id) => (indegree.get(id) ?? 0) === 0);
    let visited = 0;
    while (queue.length > 0) {
      const current = queue.shift();
      // 结构不可达：循环条件保证 queue 非空，shift 必有值。
      /* v8 ignore next 1 */
      if (current === undefined) break;
      visited += 1;
      /* v8 ignore next 1 */
      for (const next of adjacency.get(current) ?? []) {
        /* v8 ignore next 1 */
        const remaining = (indegree.get(next) ?? 0) - 1;
        indegree.set(next, remaining);
        if (remaining === 0) queue.push(next);
      }
    }
    return visited === ids.size ? null : `待办依赖存在环，请改成有向无环的步骤顺序`;
  }

  /**
   * 执行 todo_write：校验并整表替换待办、广播 todo 事件、汇总各状态计数。
   * @param call 模型传入的工具调用（含完整 todos 数组）。
   * @param ctx 工具执行上下文（取 sessionId 用于广播 todo 事件）。
   * @returns todos 非数组、content 为空、status 非法、超过上限或同时多个 in_progress 时报错。
   */
  public async handle(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const raw = call.arguments['todos'];
    if (!Array.isArray(raw)) {
      return { callId: call.id, ok: false, error: `todos 必须是数组` };
    }
    if (raw.length > TodoWriteTool.MAX_ITEMS) {
      return {
        callId: call.id,
        ok: false,
        error: `todos 最多 ${String(TodoWriteTool.MAX_ITEMS)} 条（当前 ${String(raw.length)} 条），请合并或拆分任务`,
      };
    }
    const items: TodoItem[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const entry = raw[i] as Record<string, unknown>;
      const content = typeof entry['content'] === 'string' ? (entry['content'] as string) : '';
      const status = entry['status'] as TodoStatus;
      if (content.length === 0) {
        return { callId: call.id, ok: false, error: `todos[${String(i)}].content 不能为空` };
      }
      if (!STATUSES.includes(status)) {
        return {
          callId: call.id,
          ok: false,
          error: `todos[${String(i)}].status 必须是 pending|in_progress|completed`,
        };
      }
      const idRaw = entry['id'];
      const id = typeof idRaw === 'string' ? idRaw : undefined;
      if (id !== undefined && !TodoWriteTool.ID_PATTERN.test(id)) {
        return { callId: call.id, ok: false, error: `todos[${String(i)}].id 不合法: ${String(id)}` };
      }
      const depsRaw = entry['dependsOn'];
      let dependsOn: readonly string[] | undefined;
      if (depsRaw !== undefined) {
        if (!Array.isArray(depsRaw) || !depsRaw.every((dep) => typeof dep === 'string')) {
          return { callId: call.id, ok: false, error: `todos[${String(i)}].dependsOn 必须是字符串数组` };
        }
        if (id === undefined) {
          return { callId: call.id, ok: false, error: `todos[${String(i)}].dependsOn 需要同时提供 id` };
        }
        dependsOn = [...(depsRaw as string[])];
      }
      items.push({
        content,
        status,
        ...(id !== undefined ? { id } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      });
    }
    const graphError = TodoWriteTool.validateGraph(items);
    if (graphError !== null) {
      return { callId: call.id, ok: false, error: graphError };
    }
    if (items.filter((item) => item.status === 'in_progress').length > 1) {
      return {
        callId: call.id,
        ok: false,
        error: `同一时刻最多只能有一条 in_progress；请先完成当前步骤再推进下一条`,
      };
    }
    // 按**本会话**写入（2026-09-26 审计 F7/F9）：待办端口是进程级单例，不分桶时子代理的
    // todo_write 会整表覆盖父会话的清单。
    this.port.snapshot(items, ctx.sessionId);
    this.events?.emit(this.eventFactory.todo(ctx.sessionId, items));
    const counts = items.reduce(
      (acc, it) => {
        acc[it.status] += 1;
        return acc;
      },
      { pending: 0, in_progress: 0, completed: 0 } as Record<TodoStatus, number>,
    );
    return {
      callId: call.id,
      ok: true,
      output: `已写入 ${String(items.length)} 条待办：pending ${String(counts.pending)} / in_progress ${String(counts.in_progress)} / completed ${String(counts.completed)}`,
    };
  }
}
