import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { TOOL_TARGET_ARGUMENTS } from '../../contracts/ports/tool/toolTargetArguments.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { UnifiedDiffTargets } from '../../foundation/unifiedDiffTargets.ts';

/**
 * 工具调用目标提取（M99 review-r14 P1-1 从 `ToolGate` 收敛抽出；2026-12-11 CR 修目标抢占）：
 * 「这次调用到底针对什么」的单一真源——审批展示、RuleApproval 命令条件匹配、
 * CapFlow 确认门的 target 都必须用**同一口径**，否则规则审批档会在确认门处
 * 系统性失配（策略句永远不命中命令前缀规则，用户 allow 清单被静默否决）。
 *
 * ## 为什么按工具声明取值，而不是按参数名猜（2026-12-11 CR P1-1）
 *
 * 旧实现 `command ?? path ?? url` 的优先级让**参数名**决定目标：模型给 `write_file` 多塞一个
 * `command`，审批/规则/沙箱看到的就是那个假目标，而工具只写 `path`。现在目标键来自
 * `TOOL_TARGET_ARGUMENTS`（声明式单一来源），工具自己的键与门禁看到的键由同一行数据保证；
 * 表外工具（插件）退回「全部候选并集」，宁可多展示不可漏看。
 *
 * 补丁类工具的目标来自补丁头，解析交给 `UnifiedDiffTargets`——与写盘侧
 * `PatchApplier` 共用同一份实现，避免「审批看到 --- 侧、实际写 +++ 侧」。
 */
export class ToolTargets {
  /** 纯静态类：禁止实例化。 */
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /** 表外工具的候选目标键（并集兜底：全部展示/检查，而不是按名字猜一个）。 */
  private static readonly FALLBACK_ARGUMENTS: readonly string[] = ['path', 'command', 'url'];

  /**
   * 取**全部**动作目标（多文件补丁的每一段都要过审批展示与沙箱）。
   *
   * @param call 工具调用。
   * @returns 目标清单（至少一个；无任何线索时为工具名）。
   */
  public static of(call: ToolCall): string[] {
    // 无路径类工具（run_code / subagent / …）：把载荷摘要成审批目标，避免退化成工具名。
    const text = ToolTargets.approvalTextOf(call);
    if (text !== undefined) return [text];
    if (call.name === TOOL_NAMES.workflowMemory) {
      return ['.attestkern/workflows.jsonl'];
    }
    if (call.name === TOOL_NAMES.applyPatch || call.name === TOOL_NAMES.patchCandidates) {
      const patchTargets = ToolTargets.patchTargetsOf(call);
      if (patchTargets.length > 0) return patchTargets;
    }
    const declared = TOOL_TARGET_ARGUMENTS[call.name] ?? ToolTargets.FALLBACK_ARGUMENTS;
    const values: string[] = [];
    for (const key of declared) {
      const value = call.arguments[key];
      if (typeof value === 'string' && value !== '') values.push(value);
    }
    return values.length > 0 ? values : [call.name];
  }

  /**
   * 补丁类工具的目标：新增侧全部条目（含重复，用于判定单/多文件），空则退回旧侧。
   *
   * `apply_patch` 的 `path` 只在**单文件**补丁时覆盖头目标——判定必须与写盘侧同源：
   * 写盘侧按 `PatchApplier.parseFiles(...).files.length` 计数（即 `+++` 条目数），
   * 因此这里也数 `+++`，而不是数「去重后的路径」或「两侧头行」。
   *
   * @param call 工具调用。
   * @returns 目标清单（无任何补丁头时为空）。
   */
  public static patchTargetsOf(call: ToolCall): string[] {
    const added = ToolTargets.patchTextsOfShared(call).flatMap((patch) => UnifiedDiffTargets.addedOf(patch));
    const removed = ToolTargets.patchTextsOfShared(call).flatMap((patch) => UnifiedDiffTargets.removedOf(patch));
    const targets = ToolTargets.dedupe(added);
    if (targets.length === 0) {
      targets.push(...ToolTargets.dedupe(removed));
    }
    if (targets.length === 0) return [];
    const explicit = call.arguments['path'];
    if (
      call.name === TOOL_NAMES.applyPatch &&
      added.length === 1 &&
      typeof explicit === 'string' &&
      explicit !== ''
    ) {
      return [explicit];
    }
    return targets;
  }

  /**
   * 去空串并保序去重。
   *
   * @param values 候选路径。
   * @returns 非空且不重复的路径。
   */
  private static dedupe(values: readonly string[]): string[] {
    const out: string[] = [];
    for (const value of values) {
      if (value !== '' && !out.includes(value)) out.push(value);
    }
    return out;
  }

  /**
   * 无路径/命令参数的工具：把模型真正要执行的载荷摘要成审批目标（避免退化成工具名）。
   * @param call 工具调用。
   * @returns 目标摘要；非此类工具为 undefined。
   */
  private static approvalTextOf(call: ToolCall): string | undefined {
    const key =
      call.name === TOOL_NAMES.runCode
        ? 'code'
        : call.name === TOOL_NAMES.subagent || call.name === TOOL_NAMES.delegate
          ? 'task'
          : call.name === TOOL_NAMES.runGoal
            ? 'goal'
            : call.name === TOOL_NAMES.runWorkflow
              ? 'spec'
              : undefined;
    if (key === undefined) return undefined;
    const value = call.arguments[key];
    if (typeof value !== 'string' || value === '') return undefined;
    // 审批面只展示前 120 字符（换行折叠），完整内容进日志由调用方决定。
    return value.replace(/\s+/gu, ' ').slice(0, 120);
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
