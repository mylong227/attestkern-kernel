/**
 * 自验证回环装饰器（P3）：包住 ToolPort，在「写类工具改了源码」后自动跑受限测试，
 * 把**失败摘要**回灌到该次工具结果里，让模型在同一步就拿到「改坏了」的信号。
 *
 * 设计取向（为什么不改主循环）：
 * 本仓库明确**不触碰热区**（`stepRunner` / `turnRunner` / `core/loop`）。自验证做成
 * `ToolPort` 装饰器后，零热区改动、由组合根一处装配即可生效，且天然可关（不装配=零行为）。
 *
 * 回灌纪律：
 *  - **只回灌失败摘要**（`TestFailureDigest` 限行），测试通过则**静默**（不制造无信息噪点）；
 *  - 位置候选只能引用本次工具已经声明的目标；
 *  - **定向测试**（P1-⑨ 后半）：记住上次失败文件，下次用收窄命令先跑那一批，跑通即回归全量；
 *  - 假完成探测（可选注入，装配处用 `SelfChecklist`）同样只在其**未通过**时追加提示；
 *  - 全部预算（超时 / 输出上限 / 冷却 / 每会话次数）由 `SelfVerifyPolicy` 持有；
 *  - **fail-open**：命令未能执行、探测抛错等一律不改变原工具结果，绝不因自验证本身
 *    破坏主流程（与护栏的 fail-closed 取向不同——这里不是安全边界，是质量信号）。
 */
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import { selfVerifyCommandDetector } from './selfVerifyCommandDetector.ts';
import { VerificationBudget } from './verificationBudget.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { ToolWorkspaceRoot } from '../toolWorkspaceRoot.ts';
import { MutationTargets } from './mutationTargets.ts';
import { StackFrameParser } from './stackFrameParser.ts';
import { TestEvidenceVerdict } from './testEvidenceVerdict.ts';
import { TestFailureDigest } from './testFailureDigest.ts';
import { VerdictTracer } from './verdictTracer.ts';

import type { RunTestResult } from "./selfVerifyingToolPort/runTestResult.ts";
import type { VerdictObservation } from './verdictTypes/verdictObservation.ts';
import type { VerdictObserver } from './verdictTypes/verdictObserver.ts';
// verdict 观测类型已抽至 `./verdictTypes.ts`（中性模块），以打断
// `selfVerifyingToolPort ↔ verdictTracer` 循环依赖（架构门禁 [5]）。
export type { VerdictObservation,VerdictObserver };

export type { FakeCompletionProbe } from "./selfVerifyingToolPort/fakeCompletionProbe.ts";
export type { SelfVerifyWiring } from "./selfVerifyingToolPort/selfVerifyWiring.ts";

import type { SelfVerifyWiring } from "./selfVerifyingToolPort/selfVerifyWiring.ts";

/**
 * 自验证回环装饰器：透明转发 `ToolPort` 全部方法，仅在「改源码」调用后追加回灌。
 */
export class SelfVerifyingToolPort implements ToolPort {
  /**
   * 追踪的会话数上限（超出即拒绝新会话的自动验证）。
   *
   * 依据：每条追踪项只是「已触发次数 + 最近时间 + 上次失败文件」三个小值，256 条足够覆盖
   * server 上的并发会话；上限存在的意义是把「每个见过的会话常驻一条」这条无界增长封死。
   */
  public static readonly MAX_TRACKED_SESSIONS = VerificationBudget.MAX_TRACKED_SESSIONS;

  /** 端口名（透传内层，保持审批/日志中的标识不变）。 */
  public readonly name: string;

  /**
   * 本会话**最近一次**自验证失败的可读摘要（成功即清除）。
   *
   * 供回合完成闸门（`TurnRunner` 的可选 `completionGate`）询问：模型声明「做完了」时，
   * 若这里仍有内容，说明它对源码的改动**验证未通过**却打算收尾 —— 闸门会把它回灌并再给一步
   * （有界，每回合至多一次）。返回 `undefined` 表示「最近一次验证通过」或「本会话没跑过」。
   *
   * 2026-12-12 CR R4/p19-3：`exit 0 + 一条测试都没跑` 也算失败（判据由
   * {@link TestEvidenceVerdict} 提供，与回合末闸门同一份）。
   * 预算耗尽仅说明这次未运行。上次失败由同范围的有效通过解除。
   * @param sessionId 会话 id。
   * @returns 失败摘要；无失败记录时为 undefined。
   */
  public lastFailure(sessionId: string): string | undefined {
    return this.lastFailureBySession.get(sessionId);
  }

  public releaseVerification(sessionId: string): void {
    this.observations.delete(sessionId);
    this.failingTargets.delete(sessionId);
    this.lastFailureBySession.delete(sessionId);
  }

  /** 被装饰的内层端口。 */
  private readonly inner: ToolPort;
  /** 装配项。 */
  private readonly wiring: SelfVerifyWiring;
  /** verdict 观测 + trace 落盘协作器（Laya 战略线；质量信号采集已从本装饰器抽离）。 */
  private readonly tracer: VerdictTracer;
  /** 本实例内的写后观测序号。 */
  private sequence = 0;
  private readonly observations = new Map<string, {
    readonly number: number;
    readonly root: string;
    readonly summary: VerificationSummary;
  }>();

  /** 只读闸门创建后的写后事实。序号区分观察窗口，不充当文件版本。 */
  public readonly verificationSource = (): ((sessionId: string, root: string) => VerificationSummary | undefined) => {
    const start = this.sequence;
    return (sessionId, root) => {
      const entry = this.observations.get(sessionId);
      return entry && entry.number > start && entry.root === root ? entry.summary : undefined;
    };
  };

  private readonly budget: VerificationBudget;
  /** 每会话上次失败所指向的文件（供下次「定向测试」收窄命令，P1-⑨ 后半）。 */
  private readonly failingTargets = new Map<string, readonly string[]>();
  /**
   * 每会话**最近一次**自验证失败的摘要（成功即清除）。
   *
   * 存在理由（2026-09-26 审计 A1）：自验证此前只是**信号**（把摘要追加进工具结果），模型完全可以
   * 无视它直接说「做完了」。回合完成闸门（`TurnRunner`）需要问一句「本会话最近一次验证过了吗」，
   * 本表就是它的数据源。
   */
  private readonly lastFailureBySession = new Map<string, string>();

  /**
   * @param inner 被装饰的工具端口（生产为 `RegistryToolPort`）。
   * @param wiring 装配项（策略 / 执行器 / 触发器 / 可选探测）。
   */
  public constructor(inner: ToolPort, wiring: SelfVerifyWiring) {
    this.inner = inner;
    this.wiring = wiring;
    this.budget = wiring.budget ?? new VerificationBudget(wiring.now);
    this.tracer = new VerdictTracer({
      predictor: wiring.verdictPredictor,
      observer: wiring.verdictObserver,
      mode: wiring.verdictMode,
      trace: wiring.verdictTrace,
      now: wiring.now ?? (() => Date.now()),
    });
    this.name = inner.name;
  }

  /**
   * 全部工具定义（透传）。
   *
   * @returns 内层端口的工具定义列表。
   */
  public list(): readonly ToolDefinition[] {
    return this.inner.list();
  }

  /**
   * 供模型上下文的工具子集（透传；内层不支持时回落 `list()`，与调用方缺省语义一致）。
   *
   * @returns 非 deferred 工具定义列表。
   */
  public listDirect(): readonly ToolDefinition[] {
    return this.inner.listDirect?.() ?? this.inner.list();
  }

  /**
   * 反注册工具（透传；内层不支持反注册时返回 false）。
   *
   * @param name 要反注册的工具名。
   * @returns 内层删除成功时为 true。
   */
  public unregister(name: string): boolean {
    return this.inner.unregister?.(name) ?? false;
  }

  /**
   * 执行工具调用，并在「写源码成功」后追加自验证回灌。
   *
   * @param call 工具调用。
   * @param context 工具上下文（读取 sessionId 以做每会话预算）。
   * @returns 内层结果；命中触发器且有回灌内容时，`output` 追加回灌段。
   */
  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const result = await this.inner.execute(call, context);
    if (!result.ok || !this.wiring.shouldVerify(call.name, call.arguments)) {
      return result;
    }
    const note = await this.afterSourceWrite(call, context);
    if (note === undefined) {
      return result;
    }
    const output = result.output === undefined ? note : `${result.output}\n\n${note}`;
    return { ...result, output };
  }

  /**
   * 写源码后的自验证：先做假完成探测（便宜），再按预算决定是否跑测试。
   *
   * @param call 本次工具调用（供探测读取参数）。
   * @param context 工具上下文（取 sessionId）。
   * @returns 回灌文本；无任何提示时为 `undefined`。
   */
  private async afterSourceWrite(
    call: ToolCall,
    context: ToolContext,
  ): Promise<string | undefined> {
    // Laya verdict 预判：跑测试前做一次 System-1 noul 预判。enforce 档把预判回灌进结果，
    // 供模型同一步拿到廉价信号；shadow 档仅经 observer 记 telemetry（见 VerdictTracer.observe）。
    // 决策引擎是质量信号，fail-open：预判不可用/退化时静默跳过，且不替代真实测试真值。
    const { noul, available } = await this.tracer.observe(call, context);
    const notes: string[] = [];
    const targets = MutationTargets.of(call.name, call.arguments);
    const prior = await this.recallReflections(targets);
    if (prior.length > 0) {
      notes.push(
        `[历史失败反思] 同一目标上次验证失败：${String(prior.join(`；`))}（仅供定位，不是当前真值）`,
      );
    }
    if (this.tracer.mode === 'enforce' && noul !== undefined) {
      notes.push(
        `[自验证·Laya预判] System-1 预判本次源码改动会跑通既有测试的概率 p=${String(noul.toFixed(2))}（仅供参考，不替代真实测试结果）`,
      );
    }
    const fake = await this.probeFakeCompletion(call);
    if (fake !== undefined) {
      notes.push(`[自验证·假完成探测] ${String(fake)}`);
    }
    let testRan = false;
    let testPassed: boolean | undefined;
    let testExitCode: number | undefined;
    if (!this.observations.has(context.sessionId) && this.observations.size >= SelfVerifyingToolPort.MAX_TRACKED_SESSIONS) {
      notes.push('[自验证] 会话预算表容量不足，本次改动未被验证。');
      return notes.join('\n');
    }
    const owner = context.verificationSessionId ?? context.sessionId;
    const root = ToolWorkspaceRoot.of(this.wiring.workspaceRoot, context);
    const reservation = await this.budget.claim({
      owner, actor: context.sessionId, root, turnId: context.verificationTurnId,
    }, this.wiring.policy);
    if (reservation.failed && !this.lastFailureBySession.has(context.sessionId)) {
      this.lastFailureBySession.set(context.sessionId, '[自验证] 先前的失败尚未通过复验。');
      this.observe(context, { schemaVersion: 1, state: 'failed', source: 'after-write', reason: 'previous-failure' });
    }
    if (!reservation.reason) {
      const result = await this.runTests(context, reservation, targets);
      testRan = result.ran;
      testPassed = result.passed;
      testExitCode = result.exitCode;
      if (result.note !== undefined) {
        notes.push(result.note);
      }
      if (result.ran && result.passed === false) {
        await this.rememberReflection(call, targets, result);
      }
      if (result.ran && result.passed !== undefined) {
        await this.recordProcessReward(call, context.sessionId, targets, noul, result);
      }
    } else {
      this.observe(context, { schemaVersion: 1, state: 'not-run', source: 'after-write', reason: reservation.reason,
        remainingRuns: Math.max(0, this.wiring.policy.maxRunsPerSession - reservation.runs) });
      if (reservation.reason === 'budget-unavailable') {
        notes.push('[自验证] 无法核对预算历史，本次改动未被验证。');
      } else if (reservation.reason === 'budget-capacity') {
        notes.push('[自验证] 会话预算表容量不足，本次改动未被验证。');
      } else if (reservation.reason === 'budget-exhausted' && this.lastFailureBySession.has(context.sessionId)) {
        notes.push(
          `[自验证] 本会话自验证次数预算已用尽（${String(reservation.runs)}/` +
            `${String(this.wiring.policy.maxRunsPerSession)}），本次改动**未被验证**，上次失败尚未复验。`,
        );
      }
    }
    // 配对 trace：预判（noul）与真实结果（testRan/testPassed/testExitCode）关联落盘，
    // 供离线 RLCD 温度校准与改进清单项训练。仅当 verdict 引擎启用（verdictMode 非空）时记录，
    // 避免无预判的噪声样本；落盘异常静默（fail-open）。
    this.tracer.emit(call, context, noul, available, testRan, testPassed, testExitCode);
    return notes.length > 0 ? notes.join('\n') : undefined;
  }

  /**
   * 召回同目标的失败反思（P2）；未注入/失败时为空（fail-open）。
   * @param targets 本次改动目标
   * @returns 可回灌的简短教训
   */
  private async recallReflections(targets: readonly string[]): Promise<string[]> {
    const port = this.wiring.reflections;
    if (port === undefined || targets.length === 0) return [];
    try {
      const entries = await port.recall({ targets, limit: 2 });
      return entries.map((entry) => {
        const first = entry.digest.split(/\r?\n/u)[0] as string;
        return `[${entry.toolName} exit=${String(entry.exitCode)}] ${first.slice(0, 240)}`;
      });
    } catch {
      return [];
    }
  }

  /**
   * 记录一次失败反思（P2）；未注入/失败时静默（fail-open）。
   * @param call 工具调用
   * @param targets 本次改动目标
   * @param result 测试结果
   * @returns 无返回值
   */
  private async rememberReflection(
    call: ToolCall,
    targets: readonly string[],
    result: RunTestResult,
  ): Promise<void> {
    const port = this.wiring.reflections;
    if (port === undefined || targets.length === 0 || result.note === undefined) return;
    try {
      await port.remember({
        toolName: call.name,
        targets,
        command: TestEvidenceVerdict.publicCommand(this.wiring.policy.command) ?? '宿主验证',
        exitCode: result.exitCode ?? null,
        digest: result.note.slice(0, 1_200),
      });
    } catch {
      // 反思是增强，不是主状态；写失败不得影响工具结果。
    }
  }

  /**
   * 记录步骤级过程奖励样本（P3）；未注入/失败时静默（fail-open）。
   * @param call 工具调用
   * @param targets 本次改动目标
   * @param noul Laya 预判（可选）
   * @param result 测试结果
   * @returns 无返回值
   */
  private async recordProcessReward(
    call: ToolCall,
    sessionId: string,
    targets: readonly string[],
    noul: number | undefined,
    result: RunTestResult,
  ): Promise<void> {
    const port = this.wiring.processRewards;
    if (port === undefined || result.passed === undefined) return;
    try {
      await port.record({
        sessionId,
        toolName: call.name,
        targets,
        ...(noul === undefined ? {} : { noul }),
        passed: result.passed, scope: result.scope ?? 'command',
        exitCode: result.exitCode ?? null,
        at: new Date(this.wiring.now?.() ?? Date.now()).toISOString(),
      });
    } catch {
      // 过程奖励是监督数据，不是主状态；写失败不得影响工具结果。
    }
  }

  /**
   * verdict 决策引擎的生效模式（`shadow` / `enforce` / undefined 表示未接）。
   *
   * 读出口存在的意义是**可断言**：本仓最高频缺陷形态是「配置声明了、装配层静默丢弃」，
   * 而「决策引擎到底有没有抵达自验证回环」在修补前只能靠读代码猜（2026-10 实测：CLI 与
   * 配置文件都没有引擎入口 ⇒ 恒不装配，1.7GB 权重零调用）。装配判据见
   * `tests/unit/decisionEngineWiring.test.ts`。
   * @returns 生效模式；未接 verdict 时为 undefined。
   */
  public get verdictMode(): 'shadow' | 'enforce' | undefined {
    return this.tracer.mode;
  }

  /**
   * 决策引擎是否真的抵达本装饰器（即 `verdictPredictor` 已注入）。
   * @returns 已注入为 true。
   */
  public get verdictReady(): boolean {
    return this.tracer.hasPredictor;
  }

  /** 未执行、过期或证据不足都不能消除之前的失败。只保留一份历史摘要。 */
  private observe(context: ToolContext, summary: VerificationSummary, number = ++this.sequence): void {
    const entry = this.observations.get(context.sessionId);
    if ((!entry && this.observations.size >= SelfVerifyingToolPort.MAX_TRACKED_SESSIONS)
      || (entry?.number ?? 0) > number) return;
    const root = ToolWorkspaceRoot.of(this.wiring.workspaceRoot, context);
    const last = entry?.root === root ? entry.summary : undefined;
    const previous = last?.state === 'failed' ? last : last?.previous;
    this.observations.set(context.sessionId, {
      number, root, summary: previous?.state === 'failed' && summary.state !== 'failed' && summary.state !== 'passed'
        ? { ...summary, previous } : summary,
    });
  }

  /**
   * 在受控预算内跑测试命令，失败/超时时产出回灌文本。
   *
   * 定向能力（P1-⑨ 后半）：本会话**上次**失败所指向的文件会被记住，本次改用
   * `policy.narrowedCommand(...)` 收窄命令——先跑失败的那批，而不是每次全量。
   * 跑通即清空收窄集（下次回到全量），避免「一直只跑子集」造成盲区。
   *
   * @param context 会话与取消上下文。
   * @returns 回灌文本；测试通过时为 `undefined`（静默）。
   */
  private async runTests(
    context: ToolContext, reservation: { runs: number; attemptId?: string }, targets: readonly string[],
  ): Promise<RunTestResult> {
    const { runs: run, attemptId } = reservation;
    const { sessionId, signal } = context;
    const { policy, workspaceRoot, runner } = this.wiring;
    // 2026-12-12 CR R4/p19-2：测试 cwd 按**调用期 ctx 根**解析（子代理 = 隔离工作树），
    // 装配期根只作回落——否则子代理的改动去父树验证，结论张冠李戴。
    const root = ToolWorkspaceRoot.of(workspaceRoot, context);
    const command = policy.narrowedCommand(this.failingTargets.get(sessionId) ?? []);
    const label = TestEvidenceVerdict.publicCommand(command);
    const number = ++this.sequence;
    const scope = { owner: context.verificationSessionId ?? sessionId, actor: sessionId };
    let settling = false;
    try {
      // post 钩子尚未记入本次写入。执行前冻结累计范围，最终仍由回合末读回的实际集合精确核对。
      const paths = context.priorWritePaths === null ? []
        : [...new Set([...(context.priorWritePaths ?? []), ...targets])];
      const plan = selfVerifyCommandDetector.boundPlan(root, paths, this.wiring.configuredCommand);
      const before = await this.wiring.observeRevision?.(root, signal);
      signal?.throwIfAborted();
      const outcome = await runner.run(
        command,
        root,
        policy.timeoutMs,
        policy.maxOutputBytes,
        sessionId,
        signal,
        attemptId,
      );
      signal?.throwIfAborted();
      const after = await this.wiring.observeRevision?.(root, signal);
      signal?.throwIfAborted();
      const verdict = TestEvidenceVerdict.of(command, outcome.output);
      const raw = verdict.summarize(outcome, {
        source: 'after-write', narrowed: command !== policy.command, before, after,
      });
      if (!this.budget.matchesAttempt(attemptId, raw)) {
        this.observe(context, this.budget.mismatch('after-write'), number);
        return { note: '[自验证] 验证尝试编号不匹配，请先对账。', ran: true, passed: undefined,
          exitCode: undefined, timedOut: false };
      }
      const verification = {
        ...raw, ...(plan.planId && { planId: plan.planId }),
        remainingRuns: Math.max(0, policy.maxRunsPerSession - run),
      };
      settling = true;
      const proven = TestEvidenceVerdict.bind(verification, plan);
      await this.budget.settle(scope, run, proven);
      this.observe(context, context.verificationTurnId ? proven : verification, number);
      if (outcome.timedOut) {
        const note = `[自验证回环] 测试命令超时（${String(policy.timeoutMs)}ms）：${label ?? '宿主验证'}。请先修复或缩小测试范围。`;
        this.lastFailureBySession.set(sessionId, note);
        return { note, ran: true, passed: false, exitCode: undefined, timedOut: true };
      }
      if (outcome.exitCode !== 0) {
        this.rememberFailing(sessionId, outcome.output);
        const digest = label ? this.digestOf(outcome.output, policy.maxDigestLines, targets) : '请在宿主端查看验证详情。';
        const note = `[自验证回环] 改动源码后自动跑测试未通过（exit=${String(outcome.exitCode)}）：${label ?? '宿主验证'}\n${String(digest)}`;
        this.lastFailureBySession.set(sessionId, note);
        return {
          note,
          ran: true,
          passed: false,
          exitCode: outcome.exitCode ?? undefined,
          timedOut: false,
        };
      }
      // 2026-12-12 CR R4/p19-3：退出码 0 不再等于通过——零测试 / 计数含失败 仍记失败，
      // 与回合末闸门共用 `TestEvidenceVerdict`（父会话走 kind:'status' 时同样被拦）。
      const blocker = verdict.blocker() ?? (verification.state === 'failed' ? '受信测试报告中存在失败用例。' : undefined);
      if (blocker !== undefined) {
        // 零测试多半是收窄命令把用例过滤空了：丢弃收窄集，下次回到全量命令。
        this.failingTargets.delete(sessionId);
        const note = `[自验证回环] ${blocker}`;
        this.lastFailureBySession.set(sessionId, note);
        return { note, ran: true, passed: false, exitCode: 0, timedOut: false };
      }
      this.failingTargets.delete(sessionId);
      const requiresBinding = context.verificationTurnId !== undefined || outcome.confirmedTests?.coveredPaths !== undefined;
      if (verification.state !== 'passed' || (requiresBinding && proven.state !== 'passed')) {
        return { note: undefined, ran: true, passed: undefined, exitCode: 0, timedOut: false };
      }
      if (proven.state === 'passed') this.lastFailureBySession.delete(sessionId);
      return { note: undefined, ran: true, passed: true, exitCode: 0, timedOut: false,
        scope: proven.state === 'passed' ? 'verified-paths' : 'command' };
    } catch (error) {
      const unavailable = {
        ...TestEvidenceVerdict.unavailable('after-write', error instanceof Error ? error : undefined),
        ...(attemptId && { attemptId }), remainingRuns: Math.max(0, policy.maxRunsPerSession - run),
        ...(signal?.aborted && { state: 'cancelled' as const, reason: 'cancelled' }),
      };
      if (!settling) await this.budget.settle(scope, run, unavailable);
      signal?.throwIfAborted();
      this.observe(context, unavailable, number);
      const note = `[自验证回环] 测试命令未能执行：${TestFailureDigest.publicSummary(ErrorMessage.of(error), 1)}`;
      return { note, ran: false, passed: undefined, exitCode: undefined, timedOut: false };
    }
  }

  private digestOf(output: string, maxDigestLines: number, targets: readonly string[]): string {
    const digest = TestFailureDigest.publicSummary(output, maxDigestLines);
    const locations = StackFrameParser.locate(output).filter(frame =>
      targets.includes(frame.replace(/:\d+$/u, '')));
    return locations.length === 0
      ? digest
      : `${String(digest)}\n位置候选（文件:行）：${String(locations.join(`、`))}`;
  }

  /**
   * 记住本次失败所指向的文件，供下次定向测试收窄。
   *
   * @param sessionId 会话 id。
   * @param output 测试命令的原始输出。
   * @returns 无返回值（未解析到文件时清空该会话收窄集，退回全量命令）。
   */
  private rememberFailing(sessionId: string, output: string): void {
    const files = StackFrameParser.locate(output).map((frame) => frame.replace(/:\d+$/, ''));
    if (files.length === 0) {
      this.failingTargets.delete(sessionId);
      return;
    }
    this.failingTargets.set(sessionId, files);
  }

  /**
   * 运行假完成探测（失败静默：探测本身不得阻断主流程）。
   *
   * @param call 本次工具调用。
   * @returns 未完成原因；无探测或探测无误时为 `undefined`。
   */
  private async probeFakeCompletion(call: ToolCall): Promise<string | undefined> {
    const probe = this.wiring.probeFakeCompletion;
    if (probe === undefined) {
      return undefined;
    }
    try {
      return await probe(call.name, call.arguments);
    } catch {
      return undefined;
    }
  }
}
