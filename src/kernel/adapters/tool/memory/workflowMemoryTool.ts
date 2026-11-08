import type { WorkflowMemoryPort } from '../../../../contracts/ports/memory/workflowMemory.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/**
 * Workflow Memory 工具（P4）：让模型显式记录/召回「某类任务上一次成功走完的工具序列」。
 *
 * 为什么不自动重放：工具参数与副作用不可无条件复用；这里只给参考轨迹，由模型重新判断。
 * 写入落在工作区 `.omniharness/workflows.jsonl`，有界、可手工删除。
 */
export class WorkflowMemoryTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.workflowMemory,
    description: ToolTexts.description(TOOL_NAMES.workflowMemory),
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['remember', 'recall'], description: ToolTexts.parameter(TOOL_NAMES.workflowMemory, 'action') },
        task: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.workflowMemory, 'task') },
        steps: {
          type: 'array',
          items: { type: 'string' },
          description: ToolTexts.parameter(TOOL_NAMES.workflowMemory, 'steps'),
        },
      },
      required: ['action', 'task'],
    },
  };

  /**
   * @param memory workflow 记忆端口
   */
  public constructor(private readonly memory: WorkflowMemoryPort) {}

  /**
   * 执行记忆动作。
   * @param call 工具调用
   * @param _context 工具上下文（本工具不读工作区；保留签名一致）
   * @returns 结果
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const action = String(call.arguments['action'] ?? '');
    const task = String(call.arguments['task'] ?? '').trim();
    if (task === '') {
      return { callId: call.id, ok: false, error: KernelTexts.get('workflowMemoryTool.handle.error.1') };
    }
    if (action === 'remember') {
      const steps = this.readSteps(call);
      if (typeof steps === 'string') {
        return { callId: call.id, ok: false, error: steps };
      }
      await this.memory.remember(task, steps);
      return {
        callId: call.id,
        ok: true,
        output: KernelTexts.get('workflowMemoryTool.handle.output.1', { arg0: String(steps.length), arg1: String(task.slice(0, 80)) }),
      };
    }
    if (action === 'recall') {
      const entries = await this.memory.recall(task, 3);
      if (entries.length === 0) {
        return { callId: call.id, ok: true, output: KernelTexts.get('workflowMemoryTool.handle.output.2') };
      }
      return {
        callId: call.id,
        ok: true,
        output: entries
          .map(
            (entry) =>
              `- ${entry.task.slice(0, 120)}\n  ${entry.steps.map((step) => `→ ${step}`).join(' ')}`,
          )
          .join('\n'),
      };
    }
    return {
      callId: call.id,
      ok: false,
      error: KernelTexts.get('workflowMemoryTool.handle.error.2', { arg0: String(action) }),
    };
  }

  /**
   * 读取 remember 的步骤（1–50 条非空字符串）。
   * @param call 工具调用
   * @returns 步骤数组 / 可读错误
   */
  private readSteps(call: ToolCall): readonly string[] | string {
    const raw = call.arguments['steps'];
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50) {
      return KernelTexts.get('workflowMemoryTool.readSteps.result.1');
    }
    const steps = raw.map((step) => (typeof step === 'string' ? step.trim() : ''));
    if (steps.some((step) => step === '')) {
      return KernelTexts.get('workflowMemoryTool.readSteps.result.2');
    }
    return steps;
  }
}
