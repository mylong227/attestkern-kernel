import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DecisionEngine } from '../../../../contracts/ports/decision/decisionEngine.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';
import type {
ToolCall,
ToolContext,
ToolDefinition,
ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { FileReadLimit } from '../../../util/fileReadLimit.ts';
import { log } from '../../../util/logger.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { ToolWorkspaceRoot } from '../../../util/toolWorkspaceRoot.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';
import { SelfVerifyPolicy } from '../verify/selfVerifyPolicy.ts';
import { PatchApplier } from './patchApplier.ts';
import type { Candidate } from "./patchCandidatesTool/candidate.ts";
import { WorkspaceFileCoordinator,type FileWriteLease } from './workspaceFileCoordinator.ts';

import type { CandidateRun } from "./patchCandidatesTool/candidateRun.ts";

import type { PatchCandidatesToolOptions } from "./patchCandidatesTool/patchCandidatesToolOptions.ts";
export type { PatchCandidatesToolOptions } from "./patchCandidatesTool/patchCandidatesToolOptions.ts";

/** 单次多候选验证的总测试预算（毫秒）：最多 3 候选，防止串联测试把回合拖死。 */
const MAX_TOTAL_TEST_MS = 600_000;

/**
 * 多候选补丁验证工具（P1 · Agentless 式 repair→validation）。
 *
 * 模型一次提交 2–3 份 unified diff；本工具：
 * 1. **先全部解析/试算**，非法候选在写盘前淘汰；
 * 2. 逐候选临时写入工作区 → 跑真实测试 → `finally` 恢复原文件；
 * 3. 只把**最优候选**真正写回工作区（测试通过 > LaYa noul > 改动体量）；
 * 4. 全部失败 ⇒ 一个字节都不落盘，并返回每候选的失败摘要。
 *
 * 安全边界：路径必须落在工作区；测试命令沿用 `SelfVerifyPolicy` 的探测/显式命令与预算；
 * 工具本身是写类（进 `MUTATING_TOOL_NAMES`，受审批/沙箱/串行屏障约束）。
 */
export class PatchCandidatesTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.patchCandidates,
    description: ToolTexts.description(TOOL_NAMES.patchCandidates),
    parameters: {
      type: 'object',
      properties: {
        candidates: {
          type: 'array',
          items: { type: 'string' },
          minItems: 2,
          maxItems: 3,
          description: ToolTexts.parameter(TOOL_NAMES.patchCandidates, 'candidates'),
        },
        timeout_ms: {
          type: 'number',
          description: ToolTexts.parameter(TOOL_NAMES.patchCandidates, 'timeout_ms'),
        },
      },
      required: ['candidates'],
    },
  };

  /** 真实测试执行器。 */
  private readonly runner: TestCommandRunner | undefined;
  /** LaYa 决策引擎（可选，只做 tie-breaker）。 */
  private readonly decisionEngine: DecisionEngine | undefined;
  /** 配置层测试策略（模型不可自带测试命令，避免把补丁审批变成任意命令执行）。 */
  private readonly policy: SelfVerifyPolicy | undefined;

  /**
   * @param workspaceRoot 工作区根（子智能体按 `ToolContext.workspaceRoot` 覆盖）。
   * @param options 测试执行器 / 决策引擎（测试注入）。
   */
  public constructor(
    private readonly workspaceRoot: string,
    options: PatchCandidatesToolOptions = {},
  ) {
    this.runner = options.runner;
    this.decisionEngine = options.decisionEngine;
    this.policy = options.policy;
  }

  /**
   * 执行多候选验证。
   * @param call 工具调用（candidates / test_command / timeout_ms）。
   * @param context 工具上下文（workspaceRoot / sessionId）。
   * @returns 成败结果；成功时附每候选摘要与最终选中的候选序号。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const candidates = this.readCandidates(call);
    if (typeof candidates === 'string') {
      return { callId: call.id, ok: false, error: candidates };
    }
    const root = ToolWorkspaceRoot.of(this.workspaceRoot, context);
    const guard = new WorkspaceGuard(root);
    const parsed: Candidate[] = [];
    const invalid: { readonly index: number; readonly error: string }[] = [];
    for (const [index, patch] of candidates.entries()) {
      const result = await this.prepareCandidate(root, guard, index, patch);
      if (typeof result === 'string') {
        invalid.push({ index, error: result });
      } else {
        parsed.push(result);
      }
    }
    if (parsed.length === 0) {
      return {
        callId: call.id,
        ok: false,
        error: `全部候选在写盘前被淘汰：${String(invalid.map((item) => `#${String(item.index)} ${item.error}`).join(`；`))}`,
      };
    }
    const command = this.resolveCommand(root);
    if (typeof command === 'string') {
      return { callId: call.id, ok: false, error: command };
    }
    const timeoutMs = this.timeoutOf(command, call);
    const runs: CandidateRun[] = [];
    const deadline = Date.now() + MAX_TOTAL_TEST_MS;
    for (const candidate of parsed) {
      runs.push(await this.runCandidate(root, candidate, command, timeoutMs, deadline, context));
    }
    const chosen = await this.choose(parsed, runs);
    if (chosen === undefined) {
      return {
        callId: call.id,
        ok: false,
        error:
          `全部候选均未通过真实测试，工作区已恢复原状：${String(runs
            .map((run) => `#${String(run.index)} ${run.note}`)
            .join(`；`))}` +
          (invalid.length > 0
            ? `；写盘前淘汰：${String(invalid.map((item) => `#${String(item.index)} ${item.error}`).join(`；`))}`
            : ''),
      };
    }
    const applied = await this.applyChosen(root, chosen, context);
    if (!applied.ok) {
      return { callId: call.id, ok: false, error: applied.error };
    }
    const summary = runs
      .map(
        (run) =>
          `#${String(run.index)} ${run.passed ? 'PASS' : 'FAIL'}${run.exitCode === null ? '' : ` exit=${String(run.exitCode)}`}${run.timedOut ? ' timeout' : ''}`,
      )
      .join(`；`);
    return {
      callId: call.id,
      ok: true,
      output:
        `已选候选 #${String(chosen.index)}（${String(summary)}）\n` +
        `写回文件：${String([...chosen.outputs.keys()].join(`、`))}\n` +
        (invalid.length > 0
          ? `写盘前淘汰：${String(invalid.map((item) => `#${String(item.index)} ${item.error}`).join(`；`))}`
          : ''),
    };
  }

  /**
   * 读取并校验候选数组（2–3 个非空字符串，单个长度 ≤ 128 KiB）。
   * @param call 工具调用。
   * @returns 候选文本数组，或可读错误。
   */
  private readCandidates(call: ToolCall): readonly string[] | string {
    const raw = call.arguments['candidates'];
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3) {
      return `candidates 必须是 2–3 元字符串数组（每项一份 unified diff）`;
    }
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string' || item.trim() === '') {
        return `每个候选必须是非空 unified diff 字符串`;
      }
      if (item.length > 128 * 1024) {
        return `单个候选补丁超过 128 KiB 上限`;
      }
      out.push(item);
    }
    return out;
  }

  /**
   * 解析/试算一个候选（不写盘）。
   * @param root 工作区根。
   * @param guard 路径守卫。
   * @param index 候选序号。
   * @param patch diff 文本。
   * @returns 候选对象，或可读错误。
   */
  private async prepareCandidate(
    root: string,
    guard: WorkspaceGuard,
    index: number,
    patch: string,
  ): Promise<Candidate | string> {
    const parsed = new PatchApplier().parseFiles(patch);
    if (!parsed.ok) return `解析失败：${String(parsed.error)}`;
    const targets = parsed.files.map((file) => file.targetFile).filter((target) => target !== '');
    if (targets.length === 0) return `缺少 +++ 目标文件`;
    const originals = new Map<string, string | undefined>();
    for (const target of targets) {
      if (!guard.isInside(target)) return `路径越界：${String(target)}`;
      const absolute = resolve(root, target);
      try {
        // 读前上限（2026-11-10 内存审计）：同族 edit/write/apply_patch 都已接 FileReadLimit，
        // 本工具命中的目标文件大小不受补丁大小约束（可为 GB 级），必须先 stat 再读。
        if (existsSync(absolute)) {
          await FileReadLimit.assertWithin(absolute);
        }
        originals.set(target, existsSync(absolute) ? await readFile(absolute, 'utf8') : undefined);
      } catch (error) {
        return `读取目标失败：${String(target)}（${String(ErrorMessage.of(error))}）`;
      }
    }
    const applied = new PatchApplier().applyMany(
      new Map([...originals].map(([target, content]) => [target, content ?? ''])),
      patch,
    );
    if (!applied.ok) return `应用失败：${String(applied.error)}`;
    const outputs = new Map<string, string>();
    let size = 0;
    for (const output of applied.outputs) {
      outputs.set(output.targetFile, output.content);
      size += Math.abs(output.content.length - (originals.get(output.targetFile) ?? '').length);
    }
    return { index, patch, outputs, originals, size };
  }

  /**
   * 解析测试策略：配置层策略 > 仓库证据探测；不读取模型提供的命令。
   * @param root 工作区根。
   * @returns 生效策略，或可读错误。
   */
  private resolveCommand(root: string): SelfVerifyPolicy | string {
    return (
      this.policy ??
      SelfVerifyPolicy.forWorkspace(root) ??
      `仓库没有可探测的测试命令；请启用 selfVerify 或配置测试命令`
    );
  }

  /**
   * 临时写入候选 → 跑真实测试 → 恢复原文件。
   * @param root 工作区根。
   * @param candidate 已试算候选。
   * @param command 自验证策略。
   * @returns 测试结果。
   */
  private async runCandidate(
    root: string,
    candidate: Candidate,
    command: SelfVerifyPolicy,
    timeoutMs: number,
    deadline: number,
    context: ToolContext,
  ): Promise<CandidateRun> {
    const runner = this.runner;
    const remaining = deadline - Date.now();
    if (runner === undefined || remaining <= 0) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: remaining <= 0,
        note: runner === undefined ? '未配置受控验证执行器' : '总测试预算耗尽，未运行',
      };
    }
    const coordinator = WorkspaceFileCoordinator.of(root);
    const absolutes = [...candidate.outputs.keys()].map((target) => resolve(root, target));
    try {
      // 候选验证**全程持有目标文件写锁**：临时写入 → 跑测试 → 恢复原文，期间别的会话
      // 不得改同一文件（否则测试结果与恢复都会建立在他人的并发修改上）。会话取消信号
      // 同样下传给等锁（已取消的会话不再占锁写候选）。
      return await coordinator.withWriteMany(
        absolutes,
        async (leases) => {
          // 核对必须先于 try/finally：核对不过就直接返回、不进 `restore`——恢复会把候选
          // 基于的旧原文写回，那本身就把「候选计算之后」别人的改动覆盖掉了（后续候选还会
          // 在这份过期原文上跑测试并可能被选中写回）。
          const stale = await this.staleTarget(root, candidate, leases);
          if (stale !== undefined) {
            return { index: candidate.index, passed: false, exitCode: null, timedOut: false, note: stale };
          }
          try {
            // 每个目标都已持有租约（上方核对逐个确认过）。
            for (const [target, content] of candidate.outputs) {
              await leases.get(resolve(root, target))?.write(content);
            }
            const effectiveTimeout = Math.min(timeoutMs, remaining);
            const outcome = await runner.run(
              command.command, root, effectiveTimeout, command.maxOutputBytes,
              context.sessionId, context.signal,
            );
            const passed = outcome.exitCode === 0 && !outcome.timedOut && outcome.truncated !== true;
            return {
              index: candidate.index,
              passed,
              exitCode: outcome.exitCode,
              timedOut: outcome.timedOut,
              note: passed
                ? `测试通过`
                : outcome.timedOut
                  ? `超时（${String(timeoutMs)}ms）`
                  : `失败（exit=${String(outcome.exitCode ?? 'null')}，truncated=${String(outcome.truncated === true)}）`,
            };
          } finally {
            await this.restore(root, candidate, leases);
          }
        },
        { ...(context.signal !== undefined ? { signal: context.signal } : {}) },
      );
    } catch (error) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: false,
        note: `未运行：${String(ErrorMessage.of(error))}`,
      };
    }
  }

  /**
   * 选择最优候选：通过 > 改动体量（小者）> LaYa noul（高者）> 序号。
   *
   * LaYa 只处理**同体量**的平局；2026-10-18 真实小样本 A/B（6 候选）AUC=0.600、
   * top1 错——尚不足以让它越过「更小改动」这条确定性信号。
   * @param candidates 已试算候选。
   * @param runs 测试结果。
   * @returns 胜出候选；全失败时为 undefined。
   */
  private async choose(
    candidates: readonly Candidate[],
    runs: readonly CandidateRun[],
  ): Promise<Candidate | undefined> {
    const passed = runs.filter((run) => run.passed);
    if (passed.length === 0) return undefined;
    const candidatesByIndex = new Map(candidates.map((candidate) => [candidate.index, candidate]));
    if (passed.length === 1) {
      return candidatesByIndex.get(passed[0]?.index ?? -1);
    }
    const scored = passed
      .map((run) => candidatesByIndex.get(run.index))
      .filter((candidate): candidate is Candidate => candidate !== undefined);
    const minSize = Math.min(...scored.map((candidate) => candidate.size));
    const tied = scored.filter((candidate) => candidate.size === minSize);
    if (tied.length === 1) return tied[0];
    const ranked: { candidate: Candidate; noul: number | undefined }[] = [];
    for (const candidate of tied) {
      ranked.push({ candidate, noul: await this.noulOf(candidate) });
    }
    ranked.sort((left, right) => {
      if (left.noul === right.noul) return left.candidate.index - right.candidate.index;
      if (left.noul === undefined) return 1;
      if (right.noul === undefined) return -1;
      return right.noul - left.noul;
    });
    return ranked[0]?.candidate;
  }

  /**
   * 可选 LaYa tie-breaker：只用 `noul` 预测，不改变测试真值。
   * @param candidate 候选。
   * @returns 预判概率；不可用/失败时为 undefined（fail-open）。
   */
  private async noulOf(candidate: Candidate): Promise<number | undefined> {
    const engine = this.decisionEngine;
    if (engine === undefined) return undefined;
    try {
      if (!(await engine.isAvailable())) return undefined;
      const response = await engine.decide({
        state:
          `candidate patch (${String(candidate.size)} chars changed):\n` +
          candidate.patch.slice(0, 8_000),
        questions: {
          passTest: { kind: 'noul', instructions: `这份候选补丁会跑通既有测试吗？` },
        },
      });
      if (!response.available) return undefined;
      const noul = response.answers['passTest']?.noul;
      return typeof noul === 'number' && Number.isFinite(noul) ? noul : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 写入前逐目标核对「当前内容 == 候选基于的原文」：不一致说明候选是在旧内容上算出来的，
   * 直接写会把别人的改动覆盖掉——此时整批不写，让该候选判为未运行。
   *
   * 调用方必须让它在 `try/finally` 恢复逻辑**之前**返回：恢复会把候选基于的旧原文写回，
   * 那本身就是一次对别人改动的覆盖。
   * @param root 工作区根。
   * @param candidate 候选。
   * @param leases 目标绝对路径 → 写租约。
   * @returns 冲突/错误文案；全部一致（且都已持锁）时 undefined。
   */
  private async staleTarget(
    root: string,
    candidate: Candidate,
    leases: ReadonlyMap<string, FileWriteLease>,
  ): Promise<string | undefined> {
    for (const [target] of candidate.outputs) {
      const lease = leases.get(resolve(root, target));
      if (lease === undefined) return `目标未持锁: ${String(target)}`;
      if ((await lease.read()) !== candidate.originals.get(target)) {
        return `目标 ${String(target)} 在候选计算后被修改，已放弃写入（请重读后重发候选）`;
      }
    }
    return undefined;
  }

  /**
   * 恢复候选前的文件状态（调用方仍持有全部目标写锁；测试自身改文件也一并恢复）。
   * @param root 工作区根。
   * @param candidate 候选。
   * @param leases 目标绝对路径 → 写租约。
   * @returns 无返回值。
   */
  private async restore(
    root: string,
    candidate: Candidate,
    leases: ReadonlyMap<string, FileWriteLease>,
  ): Promise<void> {
    for (const [target, content] of candidate.originals) {
      const lease = leases.get(resolve(root, target));
      try {
        if (lease === undefined) throw new Error(`目标未持锁: ${String(target)}`);
        if (content === undefined) {
          await lease.remove();
        } else {
          await lease.write(content);
        }
      } catch (error) {
        log.warn('tool.patch_candidates.restore.failed', {
          target,
          error: ErrorMessage.of(error),
        });
      }
    }
  }

  /**
   * 把胜出候选正式写回工作区（含 `.bak` 备份；失败回滚）。
   *
   * 与临时验证阶段同一把锁（同样受会话取消信号约束）：写回前核对「当前内容 == 候选原文」，
   * 防止在候选跑测试期间别的会话改了目标文件后仍被候选覆盖。
   * @param root 工作区根。
   * @param chosen 胜出候选。
   * @param context 工具上下文（sessionId 归属账本基线；signal 约束等锁）。
   * @returns 成功/失败。
   */
  private async applyChosen(
    root: string,
    chosen: Candidate,
    context: ToolContext,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
    const coordinator = WorkspaceFileCoordinator.of(root);
    const absolutes = [...chosen.outputs.keys()].map((target) => resolve(root, target));
    try {
      await coordinator.withWriteMany(
        absolutes,
        async (leases) => {
          for (const [target] of chosen.outputs) {
            const lease = leases.get(resolve(root, target));
            if (lease === undefined) throw new Error(`目标未持锁: ${String(target)}`);
            if ((await lease.read()) !== chosen.originals.get(target)) {
              throw new Error(`目标 ${String(target)} 在候选验证期间被其他会话修改，已放弃写回`);
            }
          }
          try {
            for (const [target, content] of chosen.outputs) {
              const lease = leases.get(resolve(root, target));
              if (lease === undefined) throw new Error(`目标未持锁: ${String(target)}`);
              await lease.backup();
              await lease.write(content);
            }
          } catch (error) {
            await this.restore(root, chosen, leases);
            throw error;
          }
        },
        { ...(context.signal !== undefined ? { signal: context.signal } : {}) },
      );
      // 2026-11-07 审计 P1-33：写回成功后必须更新内容台账基线，否则下一次三方合并会拿
      // **过期基线**当共同祖先（把已落盘的改动误判成冲突/伪合并）。仅在整批写回成功后记。
      for (const [target, content] of chosen.outputs) {
        coordinator.ledger.remember(resolve(root, target), content, context.sessionId);
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: `写回候选失败: ${String(ErrorMessage.of(error))}` };
    }
  }

  /**
   * 单候选测试超时：显式 `timeout_ms` > policy；封顶 300s，下限 1s。
   * @param policy 自验证策略。
   * @returns 毫秒。
   */
  private timeoutOf(policy: SelfVerifyPolicy, call: ToolCall): number {
    const raw = call.arguments['timeout_ms'];
    const requested =
      typeof raw === 'number' && Number.isFinite(raw) && raw > 0
        ? Math.floor(raw)
        : policy.timeoutMs;
    return Math.min(policy.timeoutMs, Math.max(1_000, requested));
  }
}
