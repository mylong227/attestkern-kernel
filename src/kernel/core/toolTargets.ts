import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool.ts';

/**
 * 工具调用目标提取（M99 review-r14 P1-1 从 `ToolGate` 收敛抽出）：
 * 「这次调用到底针对什么」的单一真源——审批展示、RuleApproval 命令条件匹配、
 * CapFlow 确认门的 target 都必须用**同一口径**，否则规则审批档会在确认门处
 * 系统性失配（策略句永远不命中命令前缀规则，用户 allow 清单被静默否决）。
 */
export class ToolTargets {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 取**全部**动作目标（多文件补丁的每一段都要过审批展示与沙箱）。
   *
   * `+++` 与 `---` 都参与：删除文件时 `+++` 是 `/dev/null`，真实目标是 `---` 一侧；
   * 新建文件则相反。两侧都收并去重，兼容 `a/`、`b/` 前缀。
   * @param call 工具调用。
   * @returns 目标清单（至少一个；无任何线索时为工具名）。
   */
  public static of(call: ToolCall): string[] {
    const direct =
      call.arguments['command'] ?? call.arguments['path'] ?? call.arguments['url'];
    if (call.name === TOOL_NAMES.workflowMemory) {
      return ['.omniharness/workflows.jsonl'];
    }
    if (call.name === TOOL_NAMES.applyPatch || call.name === TOOL_NAMES.patchCandidates) {
      const targets: string[] = [];
      for (const patch of ToolTargets.patchTextsOfShared(call)) {
        for (const line of patch.split(/\r?\n/u)) {
          const match = /^(?:\+\+\+|---) (.+)$/u.exec(line);
          if (match === null) continue;
          const raw = match[1]?.trim() ?? '';
          if (raw === '' || raw === '/dev/null') continue;
          const normalized = raw.replace(/^[ab]\//u, '');
          if (!targets.includes(normalized)) targets.push(normalized);
        }
      }
      if (targets.length > 0) {
        // 单文件补丁的 `path` 会**覆盖**补丁头（ApplyPatchTool.resolveTargets 同规则）：
        // 审批/沙箱必须看到真正被写的那个目标，否则「批准 README、实际写 .git/hooks」。
        const explicit = call.arguments['path'];
        if (call.name === TOOL_NAMES.applyPatch && typeof explicit === 'string' &&
            explicit !== '' && targets.length === 1) {
          return [explicit];
        }
        return targets;
      }
    }
    if (typeof direct === 'string' && direct !== '') {
      return [direct];
    }
    return [call.name];
  }

  /**
   * 取补丁文本（单补丁 / 多候选）——`ToolGate` 同口径委托点。
   * @param call 工具调用。
   * @returns 非空补丁文本数组（无则为空）。
   */
  public static patchTextsOfShared(call: ToolCall): string[] {
    if (call.name === TOOL_NAMES.patchCandidates) {
      const raw = call.arguments['candidates'];
      return Array.isArray(raw)
        ? raw.filter((item): item is string => typeof item === 'string')
        : [];
    }
    const patch = call.arguments['patch'];
    return typeof patch === 'string' ? [patch] : [];
  }
}
