import { stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { DecisionEngine } from '../../../../contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { AtomicFileWriter } from '../../../util/api/fileAccess.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { FileReadLimit } from '../../../util/api/readLimit.ts';
import { log } from '../../../util/api/logging.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { TextBom } from '../../../../foundation/textBom.ts';
import { ToolWorkspaceRoot } from '../../../util/api/workspaceFiles.ts';
import { WorkspaceGuard } from '../../../util/api/workspace.ts';
import { SelfVerifyPolicy } from '../verify/selfVerifyPolicy.ts';
import { PatchApplier } from './patchApplier.ts';
import type { Candidate } from "./patchCandidatesTool/candidate.ts";
import { FileContentLedger } from './fileContentLedger.ts';
import { WorkspaceFileCoordinator, type FileWriteLease } from './workspaceFileCoordinator.ts';
import type { CandidateRun } from "./patchCandidatesTool/candidateRun.ts";
import { PatchedFileJournal, type PatchedFileJournalEntry } from './patchCandidatesTool/patchedFileJournal.ts';
import { stagedCandidateRunner } from './patchCandidatesTool/stagedCandidateRunner.ts';
import type { PatchCandidatesToolOptions } from "./patchCandidatesTool/patchCandidatesToolOptions.ts";
import { ErrorCode, AttestError } from '../../../../contracts/errors/attestError.ts';
export type { PatchCandidatesToolOptions } from "./patchCandidatesTool/patchCandidatesToolOptions.ts";

/** 单次多候选验证的总测试预算（毫秒）：最多 3 候选，防止串联测试把回合拖死。 */
const MAX_TOTAL_TEST_MS = 600_000;

/**
 * 多候选补丁验证工具（P1 · Agentless 式 repair→validation）。
 *
 * 模型一次提交 2–3 份 unified diff；本工具：
 * 1. **先全部解析/试算**，非法候选在写盘前淘汰；
 * 2. 逐候选验证：
 *    - `staging:true`（生产组合根默认）：候选写入临时隔离拷贝，测试命令在拷贝里跑，
 *      真实工作区在试验期间**一个字节都不改**；
 *    - `staging:false`（兼容旧契约 / 依赖真实路径副作用的测试）：临时写入工作区 →
 *      跑真实测试 → `finally` 恢复原文件（窗口内改动留档 + 崩溃恢复日志兜底）；
 * 3. 只把**最优候选**真正写回工作区（测试通过 > LaYa noul > 改动体量）；
 * 4. 全部失败 ⇒ 候选一个字节都不落盘，并返回每候选的失败摘要。
 *
 * 安全边界：路径必须落在工作区；测试命令沿用 `SelfVerifyPolicy` 的探测/显式命令与预算；
 * 工具本身是写类（进 `MUTATING_TOOL_NAMES`，受审批/沙箱/串行屏障约束）。
 */
export class PatchCandidatesTool {
  /** 文本读取前大小闸（实例持有，不通过静态 I/O）。 */
  private readonly readLimit = new FileReadLimit(stat);
  /** 留档目录（工作区内、通常被 gitignore；文件名 = 目标 + 候选序号 + 内容摘要；不自动回收）。 */
  private static readonly ARCHIVE_DIR = '.attestkern/patch-candidates/';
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
  private readonly timeoutMs: number;
  /** 候选试跑是否使用隔离拷贝（生产组合根开启）。 */
  private readonly staging: boolean;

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
    this.timeoutMs = options.policy?.timeoutMs ?? SelfVerifyPolicy.resolveTimeoutMs();
    this.staging = options.staging === true;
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
    // R3-U4：先消费上次试跑崩溃留下的恢复日志（只还原「当前内容正是候选写入内容」的目标）。
    const recovered = await new PatchedFileJournal(root).recover();
    const recoveryNote =
      recovered.length === 0
        ? ''
        : `\n注意：已从上次试跑崩溃留下的恢复日志还原 ${String(recovered.length)} 个文件：${recovered.join('、')}`;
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
        error: `全部候选在写盘前被淘汰：${String(invalid.map((item) => `#${String(item.index)} ${item.error}`).join(`；`))}${recoveryNote}`,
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
    const archiveNote = PatchCandidatesTool.archiveNote(runs) + recoveryNote;
    if (chosen === undefined) {
      const restoreFailures = runs.flatMap((run) => run.restoreFailures ?? []);
      const verdict =
        restoreFailures.length === 0
          ? `全部候选均未通过真实测试，工作区已恢复原状`
          : `全部候选均未通过真实测试；以下目标**未能恢复**（仍是补丁后内容，需重试或手工还原）：${restoreFailures.join('、')}`;
      return {
        callId: call.id,
        ok: false,
        error:
          `${verdict}：${String(runs
            .map((run) => `#${String(run.index)} ${run.note}`)
            .join(`；`))}` +
          (invalid.length > 0
            ? `；写盘前淘汰：${String(invalid.map((item) => `#${String(item.index)} ${item.error}`).join(`；`))}`
            : '') +
          archiveNote,
      };
    }
    const applied = await this.applyChosen(root, chosen, context);
    if (!applied.ok) {
      return { callId: call.id, ok: false, error: applied.error + archiveNote };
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
          : '') +
        archiveNote,
    };
  }

  /**
   * 留档提示（验证期间目标被改动过的候选：恢复前的内容留在哪里）与恢复日志提示。
   *
   * @param runs 候选运行结果。
   * @returns 追加到结果的说明（没有留档/未完成恢复时为空串）。
   */
  private static archiveNote(runs: readonly CandidateRun[]): string {
    const archived = runs.flatMap((run) => run.archived ?? []);
    const journals = [
      ...new Set(
        runs
          .filter((run) => (run.restoreFailures ?? []).length > 0 && run.journal !== undefined)
          .map((run) => run.journal as string),
      ),
    ];
    const archivedNote =
      archived.length === 0
        ? ''
        : `\n注意：验证期间目标被改动，恢复前的内容已留档到 ${archived.join('、')}`;
    const journalNote =
      journals.length === 0
        ? ''
        : `\n注意：恢复未完成，原内容已留在 ${journals.join('、')}（下次调用 patch_candidates 会自动还原）`;
    return archivedNote + journalNote;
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
    // parseFiles 成功路径已保证每个文件的目标路径非空，map 结果必非空。
    const targets = parsed.files.map((file) => file.targetFile);
    const originals = new Map<string, string | undefined>();
    for (const target of targets) {
      if (!guard.isInside(target)) return `路径越界：${String(target)}`;
      const absolute = resolve(root, target);
      try {
        // 读前上限（2026-11-10 内存审计）：同族 edit/write/apply_patch 都已接 FileReadLimit，
        // 本工具命中的目标文件大小不受补丁大小约束（可为 GB 级），必须先 stat 再读。
        if (existsSync(absolute)) {
          await this.readLimit.assertWithin(absolute);
        }
        originals.set(target, existsSync(absolute) ? TextBom.strip(await readFile(absolute, 'utf8')) : undefined);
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
      SelfVerifyPolicy.forWorkspace(root, { timeoutMs: this.timeoutMs }) ??
      `仓库没有可探测的测试命令；请启用 selfVerify 或配置测试命令`
    );
  }

  /**
   * 临时写入候选 → 跑真实测试 → 恢复原文件（窗口内的改动先留档，见 {@link restore}）。
   * 执行器抛错同样走恢复，候选记为「未运行」。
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
    if (runner === undefined) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: false,
        note: '未配置受控验证执行器',
      };
    }
    // 生产路径：候选写入隔离拷贝，真实工作区在试验期间不被改动。
    if (this.staging) {
      return await stagedCandidateRunner.run({
        root,
        candidate,
        command,
        timeoutMs,
        deadline,
        context,
        runner,
      });
    }
    const remaining = deadline - Date.now();
    // 只有前序候选把 600s 总预算跑光才会出现（时间维度，单测不可稳定构造）。
    /* v8 ignore next 8 */
    if (remaining <= 0) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: true,
        note: '总测试预算耗尽，未运行',
      };
    }
    const coordinator = WorkspaceFileCoordinator.of(root);
    const absolutes = [...candidate.outputs.keys()].map((target) => resolve(root, target));
    // 留档路径要跟上两条出口（正常返回 / 执行器抛错），所以收在回调之外。
    const archived: string[] = [];
    // 恢复失败的目标（R4/p18-4）：恢复不是「尽力而为」，失败必须如实进结果。
    const restoreFailures: string[] = [];
    const journal = new PatchedFileJournal(root);
    let journalPath: string | undefined;
    // 候选验证**全程持有目标文件写锁**：临时写入 → 跑测试 → 恢复原文，期间别的会话
    // 不得改同一文件（否则测试结果与恢复都会建立在他人的并发修改上）。会话取消信号
    // 同样下传给等锁（已取消的会话不再占锁写候选）。
    const run = await coordinator
      .withWriteMany(
        absolutes,
        async (leases): Promise<CandidateRun> => {
          // 核对必须先于 try/finally：核对不过就不进 `restore`（原因见 {@link staleTarget}）。
          const stale = await this.staleTarget(root, candidate, leases);
          if (stale !== undefined) {
            return { index: candidate.index, passed: false, exitCode: null, timedOut: false, note: stale };
          }
          // R3-U4：写候选之前先落恢复日志——崩溃后原内容仍可找回。建不成立刻放弃试跑
          // （宁可不跑测试，也不制造「改了真文件却没人知道原文」的窗口）。
          journalPath = await journal.record(PatchCandidatesTool.journalEntriesOf(candidate));
          if (journalPath === undefined) {
            return {
              index: candidate.index,
              passed: false,
              exitCode: null,
              timedOut: false,
              note: '未运行：无法建立崩溃恢复日志（一个字节都未写入）',
            };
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
            const restored = await this.restore({ root, candidate, leases });
            archived.push(...restored.archived);
            restoreFailures.push(...restored.failed);
            // 全部恢复成功才删日志；有失败就留着，下次调用由 recover() 接管。
            if (restored.failed.length === 0) await journal.clear(journalPath);
          }
        },
        { ...(context.signal !== undefined ? { signal: context.signal } : {}) },
      )
      .catch((error: unknown): CandidateRun => ({ index: candidate.index, passed: false, exitCode: null, timedOut: false, note: `未运行：${String(ErrorMessage.of(error))}` }));
    return {
      ...run,
      ...(archived.length === 0 ? {} : { archived }),
      ...(restoreFailures.length === 0 ? {} : { restoreFailures }),
      ...(journalPath === undefined ? {} : { journal: journalPath }),
    };
  }

  /**
   * 把候选的目标清单转成恢复日志条目（原文 + 候选内容）。
   * @param candidate 已试算候选。
   * @returns 日志条目（顺序即候选输出顺序）。
   */
  private static journalEntriesOf(candidate: Candidate): PatchedFileJournalEntry[] {
    const entries: PatchedFileJournalEntry[] = [];
    for (const [target, content] of candidate.outputs) {
      entries.push({ target, original: candidate.originals.get(target) ?? null, patched: content });
    }
    return entries;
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
      // 进入本分支时 passed 长度必为 1，下标必在界内；?? -1 只为类型收口。
      /* v8 ignore next 1 */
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

  /** 目标当前内容是否就是候选基于的原文（新建文件的原文为 undefined）。 */
  private static isOriginal(candidate: Candidate, target: string, current: string | undefined): boolean {
    return current === candidate.originals.get(target);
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
      // outputs 的路径都来自本次 withWriteMany 的 absolutes；守卫只为类型收口。
      /* v8 ignore next 1 */
      if (lease === undefined) return `目标未持锁: ${String(target)}`;
      if (!PatchCandidatesTool.isOriginal(candidate, target, await lease.read())) {
        return `目标 ${String(target)} 在候选计算后被修改，已放弃写入（请重读后重发候选）`;
      }
    }
    return undefined;
  }

  /**
   * 恢复候选前的文件状态（调用方仍持有全部目标写锁；测试自身改文件也一并恢复）。
   *
   * 测试窗口内目标被别人改过时（测试自身的副作用，或绕过锁的外部写入者），恢复前把窗口内的
   * 内容留档并记一条告警：恢复是契约，但任何改动都不该被静默覆盖。留档落在
   * `.attestkern/patch-candidates/` 下、按「目标 + 候选序号 + 内容摘要」命名——不占用 `<file>.bak`
   * （那是写回/编辑工具的备份位，会被随后的写回覆盖），候选之间、多次调用之间也互不覆盖。
   *
   * 2026-12-12 CR4（R4/p18-4）：恢复失败**不再只写日志**。失败项逐个回读核对，回报
   * 「仍为补丁后内容」还是「未确认恢复」，由调用方如实拼进结果文案——旧实现在这里吞掉异常，
   * 对外仍宣称「工作区已恢复原状」。
   * @param deps 工作区根 / 候选 / 目标绝对路径 → 写租约。
   * @returns 留档路径（相对工作区根；窗口内没有改动时为空）与恢复失败的目标说明。
   */
  private async restore(deps: {
    readonly root: string;
    readonly candidate: Candidate;
    readonly leases: ReadonlyMap<string, FileWriteLease>;
  }): Promise<{ readonly archived: readonly string[]; readonly failed: readonly string[] }> {
    const archived: string[] = [];
    const failed: string[] = [];
    for (const [target, content] of deps.candidate.originals) {
      const lease = deps.leases.get(resolve(deps.root, target));
      try {
        if (lease === undefined) throw new AttestError(ErrorCode.CONFLICT, `目标未持锁: ${String(target)}`);
        const archive = await this.archiveIfTouched(deps.root, deps.candidate, { name: target, lease });
        if (archive !== undefined) archived.push(archive);
        if (content === undefined) await lease.remove(); else await lease.write(content);
      } catch (error) {
        log.warn('tool.patch_candidates.restore.failed', {
          target,
          error: ErrorMessage.of(error),
        });
        failed.push(await PatchCandidatesTool.failureLabelOf(deps, target));
      }
    }
    return { archived, failed };
  }

  /**
   * 恢复失败目标的如实标签：回读当前内容，区分「仍为补丁后内容」与「未确认恢复」。
   * @param deps 工作区根 / 候选 / 租约表。
   * @param target 目标相对路径。
   * @returns 追加在结果里的说明。
   */
  private static async failureLabelOf(
    deps: {
      readonly root: string;
      readonly candidate: Candidate;
      readonly leases: ReadonlyMap<string, FileWriteLease>;
    },
    target: string,
  ): Promise<string> {
    const lease = deps.leases.get(resolve(deps.root, target));
    if (lease === undefined) {
      return `${target}（未确认恢复：目标未持锁）`;
    }
    try {
      const current = await lease.read();
      return current === deps.candidate.outputs.get(target)
        ? `${target}（仍为补丁后内容）`
        : `${target}（未确认恢复）`;
    } catch {
      return `${target}（未确认恢复：回读失败）`;
    }
  }

  /**
   * 窗口内目标被改过（既不是原文、也不是本候选写入的内容）⇒ 把当前内容留档并返回路径。
   *
   * 读取/留档失败只告警并返回 undefined：留档是附带保护，不能挡住随后的恢复。已有文件在
   * 窗口内被删除时没有内容可留档，但同样记一条告警——它会被随后的恢复「复活」，不该静默。
   * @param root 工作区根。
   * @param candidate 候选。
   * @param target 目标相对路径与写租约。
   * @returns 留档路径（相对工作区根）；未改动或留档失败时为 undefined。
   */
  private async archiveIfTouched(
    root: string,
    candidate: Candidate,
    target: { readonly name: string; readonly lease: FileWriteLease },
  ): Promise<string | undefined> {
    try {
      const current = await target.lease.read();
      if (current === undefined) {
        if (!PatchCandidatesTool.isOriginal(candidate, target.name, undefined)) {
          log.warn('tool.patch_candidates.restore.deleted', { target: target.name });
        }
        return undefined;
      }
      if (PatchCandidatesTool.isOriginal(candidate, target.name, current) || current === candidate.outputs.get(target.name)) return undefined;
      const digest = FileContentLedger.shortHash(FileContentLedger.hashOf(current));
      const archive = `${PatchCandidatesTool.ARCHIVE_DIR}${target.name}.${String(candidate.index)}.${digest}.bak`;
      await AtomicFileWriter.write(resolve(root, archive), current, { preserveMode: false });
      log.warn('tool.patch_candidates.restore.archived', { target: target.name, archive });
      return archive;
    } catch (error) {
      log.warn('tool.patch_candidates.restore.archive_failed', {
        target: target.name,
        error: ErrorMessage.of(error),
      });
      return undefined;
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
            // 路径都来自本次 withWriteMany 的 absolutes；守卫只为类型收口。
            /* v8 ignore next 1 */
            if (lease === undefined) throw new AttestError(ErrorCode.CONFLICT, `目标未持锁: ${String(target)}`);
            if (!PatchCandidatesTool.isOriginal(chosen, target, await lease.read())) {
              throw new AttestError(ErrorCode.CONFLICT, `目标 ${String(target)} 在候选验证期间被其他会话修改，已放弃写回`);
            }
          }
          try {
            for (const [target, content] of chosen.outputs) {
              const lease = leases.get(resolve(root, target));
              // 路径都来自本次 withWriteMany 的 absolutes；守卫只为类型收口。
              /* v8 ignore next 1 */
              if (lease === undefined) throw new AttestError(ErrorCode.CONFLICT, `目标未持锁: ${String(target)}`);
              await lease.backup();
              await lease.write(content);
            }
          } catch (error) {
            // 这里不会产生留档：上方已逐目标核对原文，窗口内只可能是原文或胜出内容。
            // 回滚失败必须进错误文案（CR4/R4/p18-4 与 apply_patch 同口径）：只说「写回失败」
            // 会让调用方以为工作区仍是原文。
            const restored = await this.restore({ root, candidate: chosen, leases });
            const detail =
              restored.failed.length === 0
                ? ''
                : `；以下目标未回滚成功（仍是补丁后内容，需重试或手工还原）：${restored.failed.join('、')}`;
            throw new AttestError(ErrorCode.CONFLICT, `${ErrorMessage.of(error)}${detail}`);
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
