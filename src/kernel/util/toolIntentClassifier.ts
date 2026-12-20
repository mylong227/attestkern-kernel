import type { ToolIntentKind, ToolIntentRisk } from '../../contracts/ports/security/toolIntent.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolIntent } from '../../contracts/ports/security/toolIntent/toolIntent.ts';

/**
 * 工具意图分类器（阶段4-d-7，ADR-007）：纯静态算法，从 ToolIntentPolicy 拆出。
 *
 * 单一真源：ToolIntentPolicy.classify / contextTaint / toolRiskScorer / core 均委托本类，
 * 不复制第二份分类口径。原类保留薄委托维持公开 API（阶段5退役）。
 */
export class ToolIntentClassifier {
  /**
   * 把工具名 + 参数归类为意图。
   * @param call 工具调用。
   * @returns 意图。
   */
  public static classify(call: ToolCall): ToolIntent {
    const name = call.name;
    const args = call.arguments;
    const reasons: string[] = [];
    let kind: ToolIntentKind = 'unknown';
    let risk: ToolIntentRisk = 'low';
    if (/^(read_file|list_dir|glob|grep|lsp_|recall|memory_search|view_image|view_media|todo_read|plan_read)/u.test(name)) {
      kind = 'read';
    } else if (/^(write_file|edit|apply_patch|patch_candidates|workflow_memory|sketch_write|scratchpad)/u.test(name)) {
      kind = 'write';
      risk = 'medium';
    } else if (/^(subagent|delegate|run_goal|run_workflow|run_plan)$/u.test(name)) {
      // 派生/编排工具本身不直接写盘，但每一步都会起真 Agent 回合（可再写盘、再跑命令）。
      // 2026-12-11 CR：此前它们落到 unknown/low，enforce 档对最强的放大入口完全失效。
      kind = 'write';
      risk = 'high';
      reasons.push(`可派生后续写类回合`);
    } else if (/^(rollback|checkpoint|delete_file)/u.test(name)) {
      kind = 'delete';
      risk = 'high';
      reasons.push(`可删除/回滚持久状态`);
    } else if (/^(shell|run_code|shell_job|shell_interactive)/u.test(name)) {
      kind = 'exec';
      const text = String(args['command'] ?? args['code'] ?? '');
      const destructive = ToolIntentClassifier.destructiveCommand(text);
      risk = destructive ? 'high' : 'medium';
      if (destructive) reasons.push(`命令命中破坏性模式`);
    } else if (/^(web_fetch|web_search)/u.test(name)) {
      kind = 'network';
      risk = 'medium';
    } else if (/^(mcp|a2a)/u.test(name) || name.includes('__')) {
      kind = 'external_tool';
      risk = 'medium';
      reasons.push(`外部工具（描述/行为不在本仓信任根内）`);
    } else if (/^(remember|memory_|workflow_memory)/u.test(name)) {
      kind = 'memory';
      risk = 'medium';
    } else if (/^(plan_|todo_)/u.test(name)) {
      // 2026-11-07 审计 P2：此分支此前写 `checkpoint|rollback`，二者已在上面 delete 分支命中
      // ⇒ 本分支对它们永远不可达（死分支），真正想覆盖的 plan_/todo_ 反而被遮蔽。
      kind = 'state';
      risk = 'medium';
    }
    return { tool: name, kind, risk, reasons };
  }

  /**
   * 检测破坏性命令模式（保守；宁可 shadow 误报，不在 enforce 漏掉明显形态）。
   * @param command 命令/代码文本。
   * @returns 是否命中。
   */
  private static destructiveCommand(command: string): boolean {
    const text = command.toLowerCase();
    return (
      /rm\s+(-[a-z]*[rf][a-z]*\s+)*\/(?:\s|$)/u.test(text) ||
      /rm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:\/|~|\$home)/u.test(text) ||
      /del\s+\/[sq]\b/u.test(text) ||
      /format\s+[a-z]:/u.test(text) ||
      /mkfs(?:\.|\s)/u.test(text) ||
      /git\s+push\s+--force/u.test(text) ||
      /(?:curl|wget)[^|]*\|\s*(?:ba)?sh\b/u.test(text) ||
      /powershell(?:\.exe)?\s+-(?:enc|encodedcommand)\b/u.test(text) ||
      // 2026-11-07 审计 P2：旧式 `/(?:shutdown|reboot)\b/` 会在任意文本（注释/文档参数）
      // 里误报。收紧到「命令位置」：行首或 shell 分隔符之后。
      /(?:^|[;&|]\s*|\bsudo\s+)(?:shutdown|reboot)\b/u.test(text)
    );
  }
}
