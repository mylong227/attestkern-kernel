import { createHash } from 'node:crypto';
import { WriteOwnership } from '../../../foundation/writeOwnership.ts';
import { VerificationScope } from '../../../foundation/verificationScope.ts';
import { normalize, sep } from 'node:path';
import { lstatSync } from 'node:fs';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolHookContext } from '../../../contracts/ports/tool/toolHook/toolHookContext.ts';
import type { ToolHooks } from '../../../contracts/ports/tool/toolHook/toolHooks.ts';
import { FILE_WRITE_TOOL_NAMES, MUTATING_TOOL_NAMES, TOOL_NAMES } from '../../../contracts/ports/tool/toolNames.ts';
import { MutationTargets } from '../tool/verify/mutationTargets.ts';
import { BoundedFileObserver, ConditionalFileSet } from '../../util/api/fileAccess.ts';
import { WorkspaceGuard } from '../../util/api/workspace.ts';
import type { ShellEffect } from "./turnDiffHooks/shellEffect.ts";

/**
 * 从 FILE_WRITE_TOOL_NAMES 派生。多文件补丁逐项核对，候选方案工具无确定清单，无法追踪。
 */
export const TRACKED_WRITE_TOOLS: ReadonlySet<string> = new Set<string>(
  [...FILE_WRITE_TOOL_NAMES].filter((name) => name !== TOOL_NAMES.patchCandidates),
);

/**
 * 变更追踪钩子（#M5，回合内写类工具的前后快照）。
 *
 * 写类工具执行前读一次 baseline、执行后取一次快照，喂给 `TurnDiffTracker`，
 * 使回合结束时能产出完整 unified diff，而无需重扫整个工作区。
 *
 * **基线只在 tracker 里存一份**（2026-10-03 修，PROJECT_BOARD §3-2）：旧实现让本类自持一张
 * `Map<path, before>`，而回合结束时 `TurnRunner` 只调 `tracker.reset()`——那张表**从不清理**
 * 且**只增不减**。后果两层：
 *  ① 回合 2 再写同一文件时，`baseline.has(path)` 命中回合 1 的记录 ⇒ diff 的 before 侧是
 *     回合 1 之前的内容，`turn_diff` 事件呈现**跨回合累计差异**；
 *  ② 长会话里那张表按被触碰过的文件数单调增长。
 * 现在钩子只负责「本回合是否已为该路径读过盘」（`tracker.hasBaseline`），其余交给 tracker：
 * 它随 `reset()` 一起清空，跨回合复用**在结构上不可能**发生。
 *
 * **shell 边界（2026-10-20）**：只精确追踪**单目标、无通配符**的 `del` / `erase` / `rm`
 *（删除会渲染成全量删除行）；其余可能改动工作区的 shell 命令（copy/move/重定向/脚本执行/
 * 依赖安装…）一律让本回合 diff 失效。宁可没有 diff，也不给一份漏掉删除/移动的差异。
 */
export class TurnDiffHooks {
  /** 工作区边界守卫（词法 + realpath 双重判定，拦 symlink 逃逸）。 */
  private readonly guard: WorkspaceGuard;
  private readonly files = new BoundedFileObserver();
  private readonly observations = new WeakMap<ToolHookContext, NonNullable<ReturnType<
    NonNullable<SandboxPort['observeExtensionWrites']>
  >>>();

  public constructor(
    /** 变更追踪端口：基线/写入结果经它记入回合 diff（**基线的唯一事实源**）。 */
    private readonly tracker: TurnDiffTrackerPort,
    /** 工作区根目录（相对路径拼接基准）。 */
    workspaceRoot: string,
    private readonly overrides?: {
      readonly names: readonly string[] | 'all'; readonly begin: SandboxPort['observeExtensionWrites'];
    },
  ) {
    this.guard = new WorkspaceGuard(workspaceRoot);
  }

  /** 产出可注册进 `ToolHookRunner` 的钩子组。
   * @returns pre/post 钩子对：pre 抓基线，post 抓写后内容并喂给 tracker。
   */
  public hooks(): ToolHooks {
    return {
      pre: context => this.observe(context, () => this.captureBaseline(context)),
      post: (context, result) => this.observe(context, () => this.captureResult(context, result)),
    };
  }

  private async observe(context: ToolHookContext, sample: () => Promise<void>): Promise<void> {
    try {
      await sample();
    } catch {
      // 钩子失败可能只触发告警，必须先在本回合撤销完整性，且不透出后端异常原文。
      this.observations.delete(context);
      this.tracker.invalidate(context.sessionId);
    }
  }

  /** 执行前登记基线。不可追踪的命令可能先写盘再失败、取消，不能等 post 才撤销。 */
  private async captureBaseline(context: ToolHookContext): Promise<void> {
    const { sessionId } = context;
    if (this.overrides?.names === 'all' || this.overrides?.names.includes(context.toolName)) {
      const proof = this.overrides.begin?.({ sessionId, toolName: context.toolName, target: context.target });
      if (proof && Array.isArray(proof.candidates) && proof.candidates.length <= VerificationScope.MAX_PATHS) {
        const candidates = proof.candidates.map(path => TurnDiffHooks.key(path));
        if (candidates.every(path => path && path !== '.' && !/[\r\n]/u.test(path))
          && new Set(candidates).size === candidates.length) {
          this.observations.set(context, { candidates, observed: proof.observed.bind(proof) });
        }
      }
    }
    const paths = this.targets(context);
    if (!paths) {
      this.tracker.invalidate(sessionId);
      return;
    }
    for (const path of paths) {
      const before = await this.readText(path);
      const tracked = this.tracker.hasBaseline(sessionId, path);
      if (before === undefined || (tracked && !this.tracker.matchesCurrent?.(sessionId, path, before))) {
        this.tracker.invalidate(sessionId);
        return;
      }
      if (!tracked) this.tracker.recordBaseline(sessionId, path, before);
    }
  }

  /** 所有候选都要读回，未报写入的候选必须能证明没有改变。 */
  private async captureResult(context: ToolHookContext, result: ToolResult): Promise<void> {
    const { sessionId, toolName } = context;
    const paths = this.targets(context);
    const proof = this.observations.get(context);
    this.observations.delete(context);
    if (paths?.length === 0 && !proof) return;
    if (!paths || !result.ok) {
      this.tracker.invalidate(sessionId);
      return;
    }
    const observed = proof?.observed();
    if (proof && (!Array.isArray(observed) || observed.length > paths.length)) {
      this.tracker.invalidate(sessionId);
      return;
    }
    const actual = observed?.map(item => item.path) ?? (toolName === TOOL_NAMES.applyPatch ? result.writtenPaths : paths);
    if (!Array.isArray(actual)) {
      this.tracker.invalidate(sessionId);
      return;
    }
    const reported = new Set<string>(actual.map(path => TurnDiffHooks.key(path)));
    const candidates = new Set(paths);
    const declared = proof && result.writtenPaths?.map(path => TurnDiffHooks.key(path));
    if (reported.size !== actual.length || [...reported].some(path => !candidates.has(path))
      || (declared && (new Set(declared).size !== actual.length || declared.length !== actual.length
        || declared.some(path => !reported.has(path))))) {
      this.tracker.invalidate(sessionId);
      return;
    }
    for (const path of paths) {
      if (!this.tracker.hasBaseline(sessionId, path)) {
        this.tracker.invalidate(sessionId);
        return;
      }
      const after = await this.readText(path);
      if (after === undefined) {
        this.tracker.invalidate(sessionId);
        return;
      }
      if (proof || toolName === TOOL_NAMES.applyPatch) {
        const unchanged = this.tracker.matchesCurrent?.(sessionId, path, after);
        if (!reported.has(path) && unchanged) continue;
        if (!reported.has(path) || unchanged) {
          this.tracker.invalidate(sessionId);
          return;
        }
      }
      if (!proof && (after === null) !== (toolName === TOOL_NAMES.shell)) {
        this.tracker.invalidate(sessionId);
        return;
      }
      if (observed && reported.has(path)) {
        const entry = observed.find(item => TurnDiffHooks.key(item.path) === path);
        if (!entry || !this.tracker.matchesDigest?.(sessionId, path, entry.before)
          || entry.after !== (after === null ? null : VerificationScope.digest(after))) {
          this.tracker.invalidate(sessionId);
          return;
        }
      }
      if (result.writeEvidence) {
        const change = result.writeEvidence.find(entry => TurnDiffHooks.key(entry.path) === path);
        const digest = after === null ? null : createHash('sha256').update(after).digest('hex');
        if (change?.backupDigest) {
          if (change.before !== change.backupDigest || !this.tracker.noteBackup) {
            this.tracker.invalidate(sessionId);
            return;
          }
          this.tracker.noteBackup(sessionId, WriteOwnership.backupPath(path), change.backupDigest);
        }
        if (change ? change.after !== digest || !this.tracker.matchesDigest?.(sessionId, path, change.before)
          : !this.tracker.matchesCurrent?.(sessionId, path, after)) {
          this.tracker.invalidate(sessionId);
          return;
        }
      }
      this.tracker.noteWrite(sessionId, path, after);
    }
  }

  /** 只接纳完整匹配的查询与单文件删除。未识别的程序、参数或命令组合一律不可追踪。 */
  public static classifyShell(command: string): ShellEffect {
    const text = command.trim();
    if (!text || /^(?:pwd|dir|ls(?:[ \t]+-[la]+)?|node[ \t]+(?:-v|--version)|(?:python3?|py)[ \t]+(?:-V|--version))$/u.test(text)) {
      return { kind: 'readonly' };
    }
    const deletion = /^(?:rm(?:[ \t]+-f)?(?:[ \t]+--)?|(?:del|erase)(?:[ \t]+\/[fq])*)[ \t]+("[^"]+"|'[^']+'|[^\s"']+)$/u.exec(text);
    if (!deletion) return { kind: 'mutate' };
    const target = deletion[1]!;
    if (target.startsWith("'") && !text.startsWith('rm')) return { kind: 'mutate' };
    const path = target.replace(/^["']|["']$/gu, '');
    if (!/^[\p{L}\p{N}_.][\p{L}\p{N}_. /-]*$/u.test(path)
      || path.split('/').some(part => !part || (part !== '.' && /[. ]$/u.test(part)))) return { kind: 'mutate' };
    return { kind: 'delete', path };
  }

  /** 空列表表示不涉及写盘，undefined 表示无法确认目标。 */
  private static key(path: string): string {
    return normalize(path).split(sep).join('/');
  }

  private targets(context: ToolHookContext): readonly string[] | undefined {
    const { toolName, args } = context;
    // 可执行的同名扩展不能继承内置工具的只读或写入范围保证。
    if (this.overrides?.names === 'all' || this.overrides?.names.includes(toolName)) {
      return this.observations.get(context)?.candidates;
    }
    if (!Object.values(TOOL_NAMES).some(name => name === toolName)) return undefined;
    if (toolName === TOOL_NAMES.shell) {
      const effect = TurnDiffHooks.classifyShell(String(args?.['command'] ?? ''));
      if (effect.kind === 'delete') return [TurnDiffHooks.key(effect.path)];
      return effect.kind === 'readonly' ? [] : undefined;
    }
    if (!TRACKED_WRITE_TOOLS.has(toolName)) {
      // 审批与串行屏障按工具最危险动作判定，差异跟踪只豁免确认不写入的查询动作。
      if ((toolName === TOOL_NAMES.scratchpad && args?.['action'] === 'read')
        || (toolName === TOOL_NAMES.workflowMemory && args?.['action'] === 'recall')
        || (toolName === TOOL_NAMES.memoryDirectory && args?.['command'] === 'view')) return [];
      const mutating: ReadonlySet<string> = MUTATING_TOOL_NAMES;
      return mutating.has(toolName) ? undefined : [];
    }
    if (!args || (toolName === TOOL_NAMES.writeFile && typeof args['content'] !== 'string')
      || (toolName === TOOL_NAMES.applyPatch && typeof args['patch'] !== 'string')) return undefined;
    const paths = MutationTargets.of(toolName, args).map(path => path && TurnDiffHooks.key(path));
    return paths.length && paths.every(path => path.trim() && !/[\r\n]/u.test(path)) ? paths : undefined;
  }

  /** 只有首次定位时的 ENOENT 是缺失；读取错误、并发替换、超限和非 UTF-8 都不能作基线。 */
  private async readText(path: string): Promise<string | null | undefined> {
    try {
      const absolute = this.guard.resolveSafe(path);
      const stat = lstatSync(absolute, { bigint: true, throwIfNoEntry: false });
      if (!stat) return null;
      const data = await this.files.read(absolute, stat, ConditionalFileSet.MAX_FILE_BYTES);
      if (!data) return undefined;
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      return undefined;
    }
  }
}
