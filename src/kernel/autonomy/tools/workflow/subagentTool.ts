import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { SubagentOrchestrator } from '../../../subagent/subagentOrchestrator.ts';
import type { SubagentResult } from '../../../subagent/subagentTypes.ts';
import { WorkflowStepResults } from '../../workflowStepResults.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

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
      return { callId: call.id, ok: false, error: `缺少子任务描述: task` };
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
    // 派生成本回灌父回合账本（缺省 undefined = 旧装配，不计量）。
    // 失败子代理同样要回灌：它已经真实烧掉的 token 不会因为 ok=false 而消失。
    if (result.usageTokens !== undefined) context.onDerivedUsage?.(result.usageTokens);
    if (!result.ok) {
      const id = result.handoff ? `[子智能体 ${result.sessionId}] ` : '';
      return { callId: call.id, ok: false, error: id + (result.error ?? '子智能体执行失败') };
    }
    return { callId: call.id, ok: true, output: this.render(result) };
  }

  /**
   * 渲染结果为带元信息的文本：首行会话 ID/步数/耗时，未完成与「改动去向」必须显式标注，
   * 否则父级会把「跑满预算」或「改动落在隔离树」读成已完成/已生效。
   * @param result 子智能体运行结果。
   * @returns 元信息 + 输出文本。
   */
  private render(result: SubagentResult): string {
    const status =
      result.truncated === true
        ? ` ⚠️ 未完成：达步数上限（结论可能不完整，建议拆小后重派或改由主会话继续）`
        : result.aborted === true
          ? ` ⚠️ 未完成：被失控熔断/取消`
          : '';
    const head = `[子智能体 ${String(result.sessionId)}] ${String(result.steps)} 步 / ${String(result.durationMs)}ms${String(status)}`;
    const writes = this.renderWrites(result);
    const verification = this.renderVerification(result);
    return [head, verification, writes, result.output].filter((part) => part !== '').join('\n');
  }

  /**
   * 验证状态标注：`failed` 与 `unverified` **同等**不得被父级读成已验证。
   *
   * 2026-12-12 CR R4/p09-3：旧实现只判 `'unverified'`，子代理以「闸门判过但判定失败」
   * 收尾时父级收到的是一行干净的 ok:true + "已完成"文本——同一次子代在工作流里是 ok:false，
   * 在 subagent 工具里却是无标注的成功。是否属于「未完成」的判据与 `WorkflowStepResults.isIncomplete`
   * 同源（不写第三份手写判定）。
   * @param result 子智能体运行结果。
   * @returns 需要标注时返回告警行；否则空串。
   */
  private renderVerification(result: SubagentResult): string {
    if (!WorkflowStepResults.isIncomplete({ verificationState: result.verificationState })) {
      return '';
    }
    return result.verificationState === 'failed'
      ? `⚠️ 该子代理本回合以**验证失败**状态收尾（完成闸门判定未通过）：` +
          `不要把它的"已完成"当作已验证事实，改动需另行验证。`
      : `⚠️ 该子代理本回合以**未验证**状态收尾（验证曾失败、二次宣告完成时未再核验）：` +
          `不要把它的"已完成"当作已验证事实。`;
  }

  /**
   * 渲染"子代理改动的去向"（无改动时返回空串）。
   * @param result 子智能体运行结果。
   * @returns 改动提示块（可能多行）。
   */
  private renderWrites(result: SubagentResult): string {
    if (result.handoff?.readOnlyReason === 'unbound') return '子根不能绑定执行后端，本次仅允许只读分析。';
    if (result.handoff && (!result.handoff.persisted || result.handoff.release !== 'released')) {
      return '子任务的存档或工作区释放未完成，禁止自动合并。';
    }
    if (result.writesForbidden === true) {
      return (
        `ℹ️ 本次子代理在**无 git 隔离**档（copy 降级）下运行，**写类工具已被禁用**：` +
        `它无法修改代码，若结论里出现"已修改"请视为不可信，改由主会话执行。`
      );
    }
    if (result.writesUnrecoverable === true) {
      return (
        `⚠️ 本次子代理**改动了文件但改动不可取回**（采集失败）。主工作区未被改动；` +
        `若结论里声称已修改代码，请勿当作已生效——改由主会话重做或重新派发。`
      );
    }
    const files = result.changedFiles ?? [];
    if (files.length === 0) {
      return '';
    }
    const truncation = result.patchTruncated === true ? `（patch 已截断，清单完整）` : '';
    const path = result.patchPath ?? `(未落盘)`;
    if (result.handoff) {
      return result.patchTruncated || !result.patchPath ? '隔离补丁不完整，禁止自动合并。'
        : `主工作区尚未改动。候选补丁 ${path}，需由宿主单独审批并在父工作区验证。`;
    }
    return (
      `⚠️ 子代理在**隔离工作树**里改动了 ${String(files.length)} 个文件${String(truncation)}，` +
      `**主工作区尚未改动**；patch 在 \`${String(path)}\`，采纳请执行 \`git apply ${String(path)}\`（或改由主会话重做）。\n` +
      `改动文件：${String(files.slice(0, 20).join(`、`))}${String(files.length > 20 ? ` …（共 ${String(files.length)} 个）` : '')}`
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
