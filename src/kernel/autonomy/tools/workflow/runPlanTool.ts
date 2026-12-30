import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { SubagentExecutionPorts } from '../../../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { TodoItem } from '../../../../contracts/ports/runtime/todo/todoItem.ts';
import type { TodoPort } from '../../../../contracts/ports/runtime/todo/todoPort.ts';
import type { EventPort } from '../../../../contracts/ports/runtime/eventPort.ts';
import type { EventFactoryPort } from '../../../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import {
  WorkflowRunner,
  DEFAULT_WORKFLOW_CONCURRENCY,
  WorkflowCycleError,
  WorkflowSpecError,
} from '../../workflowRunner.ts';
import type { WorkflowDef } from '../../../../contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowResult } from '../../workflowTypes/workflowResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * `run_plan`：把当前会话的 todo DAG 交给 WorkflowRunner 执行。
 *
 * 为什么需要它：`todo_write` 只能表达计划，不能执行；模型若按清单逐个手工推进，
 * 既无法并行、也容易漏步。本工具把 `id/dependsOn` 映射成 WorkflowDef，由既有工作流
 * 引擎按拓扑分层并发执行就绪步骤，并把每步终态回写到 todo。
 *
 * 约束：只执行未完成项；无 id 的项按列表顺序自动串行（`auto_N`），避免意外并行写盘；
 * 有 id 但无 dependsOn 的项可并行。
 */
export class RunPlanTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.runPlan,
    description: ToolTexts.description(TOOL_NAMES.runPlan),
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.runPlan, 'name') },
      },
      required: [],
    },
  };

  /**
   * @param ports 子智能体端口束（工作流各步使用）。
   * @param todo 待办端口（读取/回写）。
   * @param events 事件端口（回写 todo 快照）。
   * @param eventFactory 事件工厂。
   */
  public constructor(
    private readonly ports: SubagentExecutionPorts,
    private readonly todo: TodoPort,
    private readonly events: EventPort | undefined,
    private readonly eventFactory: EventFactoryPort,
  ) {}

  /**
   * 执行当前 todo 计划。
   * @param call 工具调用。
   * @param context 工具上下文（sessionId/signal）。
   * @returns 执行结果；空计划/环/运行失败时 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const all = this.todo.list(context.sessionId);
    const pending = all
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.status !== 'completed');
    if (pending.length === 0) {
      return { callId: call.id, ok: false, error: `当前没有未完成的 todo 步骤` };
    }
    const steps = RunPlanTool.buildSteps(pending, RunPlanTool.satisfiedIdsOf(all));
    const def: WorkflowDef = {
      name:
        typeof call.arguments['name'] === 'string' ? String(call.arguments['name']) : 'todo-plan',
      steps,
    };
    try {
      const runner = new WorkflowRunner(this.ports, {
        maxConcurrency: DEFAULT_WORKFLOW_CONCURRENCY,
        verificationSessionId: context.verificationSessionId ?? context.sessionId,
        signal: context.signal,
        persist: true,
      }, this.ports.childRuntime);
      const result = await runner.run(def);
      this.writeBack(context.sessionId, all, pending, steps, result);
      const rendered = RunPlanTool.render(result);
      return result.ok
        ? { callId: call.id, ok: true, output: rendered }
        : { callId: call.id, ok: false, error: rendered };
    } catch (error) {
      if (error instanceof WorkflowCycleError || error instanceof WorkflowSpecError) {
        return { callId: call.id, ok: false, error: error.message };
      }
      return {
        callId: call.id,
        ok: false,
        error: ErrorMessage.of(error),
      };
    }
  }

  /**
   * 已完成项 id 集合（这些依赖已满足，不能再出现在本次 DAG 里）。
   * @param all 全量待办。
   * @returns 已完成项 id。
   */
  private static satisfiedIdsOf(all: readonly TodoItem[]): ReadonlySet<string> {
    const ids = new Set<string>();
    for (const item of all) {
      if (item.status === 'completed' && item.id !== undefined) ids.add(item.id);
    }
    return ids;
  }

  /**
   * 把待办映射为工作流步骤（无 id 的项按顺序串行）。
   *
   * 2026-12-12 CR5：本次只喂**未完成**项给 runner，因此指向已完成项的 `dependsOn` 必须剔除——
   * 否则 `computeLevels` 会因「依赖不存在」抛错，一次部分成功之后该计划永久跑不动。
   * @param pending 未完成项及其原索引。
   * @param satisfied 已完成项 id（这些依赖视为已满足）。
   * @returns 工作流步骤。
   */
  private static buildSteps(
    pending: readonly { readonly item: TodoItem; readonly index: number }[],
    satisfied: ReadonlySet<string>,
  ): WorkflowDef['steps'] {
    const steps: { id: string; prompt: string; dependsOn?: readonly string[] }[] = [];
    let previous: string | undefined;
    for (const { item, index } of pending) {
      const id = item.id ?? `auto_${String(index + 1)}`;
      const declared =
        item.dependsOn !== undefined
          ? item.dependsOn
          : item.id === undefined && previous !== undefined
            ? [previous]
            : undefined;
      const dependsOn = declared?.filter((dep) => !satisfied.has(dep));
      steps.push({
        id,
        prompt: item.content,
        ...(dependsOn !== undefined && dependsOn.length > 0 ? { dependsOn } : {}),
      });
      previous = id;
    }
    return steps;
  }

  /**
   * 把工作流终态回写 todo（done/skipped → completed，其余保持 pending/in_progress）。
   * @param sessionId 会话。
   * @param all 全量待办。
   * @param pending 本次执行的未完成项。
   * @param steps 工作流步骤。
   * @param result 工作流结果。
   * @returns 无返回值。
   */
  private writeBack(
    sessionId: string,
    all: readonly TodoItem[],
    pending: readonly { readonly item: TodoItem; readonly index: number }[],
    steps: WorkflowDef['steps'],
    result: WorkflowResult,
  ): void {
    const resultById = new Map(result.steps.map((step) => [step.id, step]));
    const next = all.map((item, index) => {
      const pendingIndex = pending.findIndex((entry) => entry.index === index);
      if (pendingIndex < 0) return item;
      const stepId = steps[pendingIndex]?.id;
      // 结构不可达：pending 与 steps 同源且等长，pending 命中即 steps 同下标必有 id。
      /* v8 ignore next 1 */
      const step = stepId === undefined ? undefined : resultById.get(stepId);
      // 2026-12-12 CR4：`status:'done'` 只表示「跑到终态」——截断/熔断/验证失败也是 done 但
      // `ok:false`（见 `WorkflowStepResults.done`）。旧判据只看 status，于是没做完的步骤被写成
      // `completed`，下一次 run_plan 的 pending 过滤把它排除 ⇒ 永不重跑，UI/台账与实际不符。
      const finished = step !== undefined && (step.status === 'done' || step.status === 'skipped');
      const done = finished && step.ok !== false;
      return done ? { ...item, status: 'completed' as const } : item;
    });
    this.todo.snapshot(next, sessionId);
    this.events?.emit(this.eventFactory.todo(sessionId, next));
  }

  /**
   * 本步「没做完」的短标签。
   *
   * 注意不要复用 `WorkflowStepResults.incompletenessPrefixOf`：那是**下游注入**的前缀
   * （「前序步骤未完成…以下为兜底摘要」）且自带 `⚠️【…】`，用在本步自身上语义相反、还会双写。
   * @param step 已执行的步骤结果。
   * @returns 短标签（无标记符号）。
   */
  private static incompleteReasonOf(step: WorkflowResult['steps'][number]): string {
    if (step.truncated === true) return '达步数上限（产出可能不完整）';
    if (step.aborted === true) return '被熔断/取消（产出可能不完整）';
    if (step.verificationState === 'failed') return '验证失败';
    if (step.verificationState === 'unverified') return '未验证';
    return '未完成';
  }

  /**
   * 渲染工作流结果。
   * @param result 结果。
   * @returns 文本。
   */
  private static render(result: WorkflowResult): string {
    const lines = [`runId=${result.runId}`, result.ok ? `计划执行完成` : `计划执行有失败`];
    for (const step of result.steps) {
      // 未完成（截断/熔断/验证失败）的产出不可读作已确认事实：本步自己标一次即可。
      // 失败/阻塞步骤已有 error 文本，不再叠标记（避免噪声与重复）。
      const unfinished =
        (step.status === 'done' || step.status === 'skipped') && step.ok === false
          ? ` ⚠️ ${RunPlanTool.incompleteReasonOf(step)}`
          : '';
      lines.push(
        `- [${step.status}] ${step.id} (${String(step.durationMs)}ms)` +
          (step.error === undefined ? '' : `：${String(step.error)}`) +
          unfinished,
      );
    }
    return lines.join('\n');
  }
}
