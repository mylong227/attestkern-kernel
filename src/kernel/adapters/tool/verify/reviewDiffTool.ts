import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { ModelPort } from '../../../../contracts/ports/model/model.ts';
import { ReasoningBudget } from '../../../core/api/tokens.ts';
import { adapterEnvironment } from '../../../config/api/adapterEnvironment.ts';
import { HarnessTexts } from '../../../core/api/messages.ts';
import type {
  ReviewFinding,
  ReviewPort,
  ReviewReport,
  ReviewRequest,
  ReviewSeverity,
} from '../../../../contracts/ports/tool/review.ts';
import { log } from '../../../util/api/logging.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * `review_diff` 工具（VER-01）：干净上下文的独立审查者。
 *
 * 为什么要单独一个工具、而不是 `subagent`：subagent 默认继承父上下文/工作区，容易
 * “再问一遍同一段思考”；本工具只吃 diff + 目标 + 测试结果，从实现反推规格。
 * 输出结构化 findings，主循环可据此决定是否阻断/告警。
 */
export class ReviewDiffTool implements ReviewPort {
  private readonly reasoningEffort = ReasoningBudget.auxiliary('reviewer', undefined, adapterEnvironment.current());

  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.reviewDiff,
    description: ToolTexts.description(TOOL_NAMES.reviewDiff),
    parameters: {
      type: 'object',
      properties: {
        diff: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.reviewDiff, 'diff') },
        goal: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.reviewDiff, 'goal') },
        tests: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.reviewDiff, 'tests') },
      },
      required: ['diff', 'goal'],
    },
  };

  /**
   * @param model 审查模型（与主模型可不同；由组合根注入）。
   */
  public constructor(private readonly model: ModelPort, private readonly reviewer?: ReviewReport['reviewer']) {}

  /**
   * 执行审查。
   * @param call 工具调用。
   * @param _context 工具上下文（本回合预算与取消信号）。
   * @returns 渲染后的审查结果。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const diff = String(call.arguments['diff'] ?? '');
    const goal = String(call.arguments['goal'] ?? '');
    if (diff.trim() === '' || goal.trim() === '') {
      return { callId: call.id, ok: false, error: HarnessTexts.review('emptyInput') };
    }
    const report = await this.review({
      invokeModel: _context.invokeModel,
      signal: _context.signal,
      diff,
      goal,
      ...(typeof call.arguments['tests'] === 'string' ? { tests: call.arguments['tests'] } : {}),
    });
    if (!report.ok) {
      return { callId: call.id, ok: false, error: HarnessTexts.review('unparsable') };
    }
    // VER-05：把发现计为可观测事件（采纳/驳回由使用方另记；这里先保证“报了什么”可查）。
    log.info('review.findings', {
      sessionId: _context.sessionId,
      findings: report.findings.length,
      severities: report.findings.map((finding) => finding.severity),
    });
    return { callId: call.id, ok: true, output: ReviewDiffTool.render(report.findings) };
  }

  /**
   * 调用模型做独立审查。
   * @param request 审查输入。
   * @returns 结构化报告（解析失败时 ok:false，raw 保留原文）。
   */
  public async review(request: ReviewRequest): Promise<ReviewReport> {
    const invoke = request.invokeModel ?? ((model, input) => model.generate(input));
    const output = await invoke(this.model, {
      signal: request.signal,
      messages: [
        { role: 'system', content: HarnessTexts.review('systemPrompt') },
        {
          role: 'user',
          content: HarnessTexts.review('userPrompt', {
            goal: request.goal,
            tests: request.tests ?? HarnessTexts.review('testsMissing'),
            diff: request.diff,
          }),
        },
      ],
      tools: [],
      role: 'reviewer',
      reasoningEffort: this.reasoningEffort,
      maxOutputTokens: 4_000,
    });
    const raw = output.text ?? '';
    // 可解析的尾段不能证明模型已正常完成。兼容不提供结束原因的旧端口。
    const complete = !output.toolCalls?.length && (output.finishReason === undefined ||
      ['stop', 'end_turn', 'stop_sequence', 'completed'].includes(output.finishReason.toLowerCase()));
    const parsed = ReviewDiffTool.parse(raw);
    return {
      ok: complete && parsed !== undefined, findings: parsed?.findings ?? [], raw,
      ...(this.reviewer && { reviewer: this.reviewer }),
      ...(!complete || parsed?.partial === true ? { partial: true } : {}),
    };
  }

  /**
   * 渲染 findings（按严重度排序；无发现时明确写 advisory）。
   * @param findings 审查发现。
   * @returns 给模型/用户看的文本。
   */
  private static render(findings: readonly ReviewFinding[]): string {
    if (findings.length === 0) {
      return HarnessTexts.review('noFindings');
    }
    const order: Record<ReviewSeverity, number> = { blocker: 0, major: 1, minor: 2, nit: 3 };
    const sorted = [...findings].sort((a, b) => order[a.severity] - order[b.severity]);
    return [
      HarnessTexts.review('findingsHeader', { count: String(sorted.length) }),
      ...sorted.map((finding, index) =>
        HarnessTexts.review('findingItem', {
          index: String(index + 1),
          severity: finding.severity,
          file: finding.file,
          line: finding.line === undefined ? '' : `:${String(finding.line)}`,
          issue: finding.issue,
          evidence: finding.evidence,
          suggestion:
            finding.suggestion === undefined
              ? ''
              : HarnessTexts.review('suggestionSuffix', { suggestion: finding.suggestion }),
        }),
      ),
    ].join('\n');
  }

  /**
   * 解析模型输出为 findings。容忍 markdown 围栏与对象包裹；非法返回 undefined。
   * @param raw 模型原始文本。
   * @returns findings；无法解析时为 undefined。
   */
  private static parse(raw: string): Pick<ReviewReport, 'findings' | 'partial'> | undefined {
    const text = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '');
    try {
      const parsed: unknown = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : typeof parsed === 'object' &&
            parsed !== null &&
            Array.isArray((parsed as { findings?: unknown }).findings)
          ? (parsed as { findings: unknown[] }).findings
          : undefined;
      if (list === undefined) return undefined;
      const findings = list
        .map((item) => ReviewDiffTool.normalize(item))
        .filter((item): item is ReviewFinding => item !== undefined)
        .slice(0, 20);
      return findings.length === list.length ? { findings } : { findings, partial: true };
    } catch {
      return undefined;
    }
  }

  /**
   * 归一化一条 finding（字段缺失/非法时返回 undefined，不臆造）。
   * @param value 原始项。
   * @returns 合法 finding 或 undefined。
   */
  private static normalize(value: unknown): ReviewFinding | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const item = value as Record<string, unknown>;
    const file = typeof item['file'] === 'string' ? item['file'] : '';
    const issue = typeof item['issue'] === 'string' ? item['issue'] : '';
    if (file === '' || issue === '') return undefined;
    const severity = ReviewDiffTool.severityOf(item['severity']);
    return {
      severity,
      file,
      ...(typeof item['line'] === 'number' && Number.isFinite(item['line'])
        ? { line: Math.trunc(item['line']) }
        : {}),
      issue,
      evidence: typeof item['evidence'] === 'string' ? item['evidence'] : HarnessTexts.review('missingEvidence'),
      ...(typeof item['suggestion'] === 'string' ? { suggestion: item['suggestion'] } : {}),
    };
  }

  /**
   * 严重度归一化（未知值按 major 处理，宁可多报不可漏报）。
   * @param value 原始值。
   * @returns 合法严重度。
   */
  private static severityOf(value: unknown): ReviewSeverity {
    return value === 'blocker' || value === 'major' || value === 'minor' || value === 'nit'
      ? value
      : 'major';
  }
}
