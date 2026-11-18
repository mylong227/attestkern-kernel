import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { SubagentOrchestrator } from '../../../subagent/subagentOrchestrator.ts';
import type { SubagentResult } from '../../../subagent/subagentTypes.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/** 主会话派生子智能体时所在的深度（第一层子智能体为 1）。 */
const ROOT_DEPTH = 1;

/**
 * @beta
 * 子智能体工具：模型可派生一个进程内子智能体独立完成子任务。
 */
export class SubagentTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.subagent,
    description: ToolTexts.description(TOOL_NAMES.subagent),
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: ToolTexts.parameter(TOOL_NAMES.subagent, 'task'),
        },
        tools: {
          type: 'array',
          description: ToolTexts.parameter(TOOL_NAMES.subagent, 'tools'),
        },
        variables: {
          type: 'object',
          description: ToolTexts.parameter(TOOL_NAMES.subagent, 'variables'),
        },
      },
      required: ['task'],
    },
  };

  /**
   * @param orchestrator 子智能体编排器（独立会话创建与受限工具注入均经它）。
   */
  public constructor(private readonly orchestrator: SubagentOrchestrator) {}

  /** 派生并执行子任务。
   * @param call 工具调用（实参含 task，可选 tools / variables）。
   * @param context 工具上下文（取 sessionId 作为父会话；signal 为父会话取消信号）。
   * @returns 执行结果：成功附子智能体输出与元信息；缺 task、父已取消或子执行失败返回失败。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const task = String(call.arguments['task'] ?? '').trim();
    if (task === '') {
      return { callId: call.id, ok: false, error: KernelTexts.get('subagentTool.handle.error.1') };
    }
    // M103 双通道：variables 是**数据信道**（不透明值，子代经 get_variable 按键读取）——
    // 数据与指令分流（Multi-CaMeL boundary laundering 防御：工具输出不进 task 指令流）。
    const rawVariables = call.arguments['variables'];
    const variables =
      rawVariables !== undefined && rawVariables !== null && typeof rawVariables === 'object' && !Array.isArray(rawVariables)
        ? (rawVariables as Record<string, unknown>)
        : undefined;
    const result = await this.orchestrator.run({
      task,
      parentSessionId: context.sessionId,
      depth: ROOT_DEPTH,
      callId: call.id,
      tools: this.toolsOf(call),
      ...(variables !== undefined ? { variables } : {}),
      ...(context.delegationUsage !== undefined
        ? { delegationUsage: context.delegationUsage }
        : {}),
      // 取消传播：父会话取消信号下传（父取消 → 子代模型请求中止、不再派生新子代）。
      signal: context.signal,
    });
    if (!result.ok) {
      return { callId: call.id, ok: false, error: result.error ?? KernelTexts.get('subagentTool.handle.error.2') };
    }
    return { callId: call.id, ok: true, output: this.render(result) };
  }

  /**
   * 渲染结果为带元信息的文本（子会话 ID 可回溯完整轨迹）。
   *
   * **必须显式标注「未完成」**（2026-09-26 审计 F10）：子代理被步数截断 / 失控熔断时，
   * 它依然带着一段兜底摘要返回；若不标注，父级会把「跑满预算」读成「已完成」，据此继续往下做。
   *
   * **必须显式标注「改动落在隔离工作树里」**（2026-10-03 第六轮修看板 §8.1）：子代理的写入
   * 不会进主工作区，原先连"改过什么"都不回传 ⇒ 父级会把"子代理说改好了"读成"已经改好了"。
   * @param result 子智能体运行结果。
   * @returns 首行元信息（会话 ID/步数/耗时 + 未完成标注 + 改动去向）+ 输出文本。
   */
  private render(result: SubagentResult): string {
    const status =
      result.truncated === true
        ? KernelTexts.get('subagentTool.status.text.1')
        : result.aborted === true
          ? KernelTexts.get('subagentTool.status.text.2')
          : '';
    const head = KernelTexts.get('subagentTool.head.text.1', { arg0: String(result.sessionId), arg1: String(result.steps), arg2: String(result.durationMs), arg3: String(status) });
    const writes = this.renderWrites(result);
    const verification =
      result.verificationState === 'unverified'
        ? KernelTexts.get('subagentTool.verification.text.1') +
          KernelTexts.get('subagentTool.verification.text.2')
        : '';
    return [head, verification, writes, result.output].filter((part) => part !== '').join('\n');
  }

  /**
   * 渲染"子代理改动的去向"（无改动时返回空串）。
   * @param result 子智能体运行结果。
   * @returns 改动提示块（可能多行）。
   */
  private renderWrites(result: SubagentResult): string {
    if (result.writesForbidden === true) {
      return (
        KernelTexts.get('subagentTool.renderWrites.result.1') +
        KernelTexts.get('subagentTool.renderWrites.result.2')
      );
    }
    if (result.writesUnrecoverable === true) {
      return (
        KernelTexts.get('subagentTool.renderWrites.result.3') +
        KernelTexts.get('subagentTool.renderWrites.result.4')
      );
    }
    const files = result.changedFiles ?? [];
    if (files.length === 0) {
      return '';
    }
    const truncation = result.patchTruncated === true ? KernelTexts.get('subagentTool.truncation.text.1') : '';
    const path = result.patchPath ?? KernelTexts.get('subagentTool.path.text.1');
    return (
      KernelTexts.get('subagentTool.renderWrites.result.5', { arg0: String(files.length), arg1: String(truncation) }) +
      KernelTexts.get('subagentTool.renderWrites.result.6', { arg0: String(path), arg1: String(path) }) +
      KernelTexts.get('subagentTool.renderWrites.result.7', { arg0: String(files.slice(0, 20).join(KernelTexts.get('common.separator.ideographicComma'))), arg1: String(files.length > 20 ? KernelTexts.get('subagentTool.renderWrites.text.1', { arg0: String(files.length) }) : '') })
    );
  }

  /** 提取可选的工具白名单。
   * @param call 工具调用（实参可能含 tools 数组）。
   * @returns 合法工具名数组；未提供或全非法时为 undefined（继承默认集）。
   */
  private toolsOf(call: ToolCall): readonly string[] | undefined {
    const raw = call.arguments['tools'];
    if (!Array.isArray(raw)) {
      return undefined;
    }
    const names = raw.filter((entry): entry is string => typeof entry === 'string');
    return names.length > 0 ? names : undefined;
  }
}
