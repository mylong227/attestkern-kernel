import { RECURSION_TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { realpathSync } from 'node:fs';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { WorkflowStepBinding } from '../../contracts/ports/autonomy/workflowStepBinding.ts';
export type { WorkflowStepBinding } from '../../contracts/ports/autonomy/workflowStepBinding.ts';
import { WorkflowCycleError } from './workflowCycleError.ts';
import { WorkflowGuard } from './workflowGuard.ts';
import { WorkflowRunLock } from './workflowRunLock.ts';
import { WorkflowRunLog } from './workflowRunLog.ts';
import { WorkflowSpecError } from './workflowSpecError.ts';
import { WorkflowStepStatuses } from './workflowStepStatuses.ts';

import type { WorkflowStepStatus } from '../../contracts/ports/autonomy/workflowStepStatus.ts';
import { Agent } from '../core/agent.ts';
import { PromptInjectionGuard } from '../util/promptInjectionGuard.ts';
import { SubagentEventBridge } from '../subagent/subagentEventBridge.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../subagent/subagentTypes.ts';
import { ToolSubset } from '../subagent/toolSubset.ts';
import { ConcurrencyLimiter } from '../util/concurrency/concurrencyLimiter.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { log } from '../util/logger.ts';
import { WorkflowLayerPolicy } from './workflowLayerPolicy.ts';
import { WorkflowPriority } from './workflowPriority.ts';
import { WorkflowReadyScheduler } from './workflowReadyScheduler.ts';
import type { WorkflowRunReplay } from './workflowRunLog.ts';
import { WorkflowStepResults } from './workflowStepResults.ts';
import type { WorkflowDef } from '../../contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowResult } from './workflowTypes/workflowResult.ts';
import type { WorkflowStep } from '../../contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepResult } from './workflowTypes/workflowStepResult.ts';
import { WorkflowWriteSnapshot } from './workflowWriteSnapshot.ts';

/**
 * @beta
 * 工作流默认同层并发上限。
 */
export const DEFAULT_WORKFLOW_CONCURRENCY = 4;

/**
 * @beta
 * 工作流 DAG 中存在环。
 */

import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentPortsShape } from '../../contracts/ports/subagent/subagentPortsShape.ts';

export type { GraphNodeStatus } from '../../contracts/ports/autonomy/graphNodeStatus.ts';
export type { GraphNodeUpdate } from "./workflowRunner/graphNodeUpdate.ts";
export type { WorkflowRunnerOptions } from "./workflowRunner/workflowRunnerOptions.ts";

import type { WorkflowRunnerOptions } from "./workflowRunner/workflowRunnerOptions.ts";

import type { RunContext } from "./workflowRunner/runContext.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { createHash } from 'node:crypto';

/**
 * @beta
 * 工作流 DAG 编排器：
 * 把多步任务组织为有向无环图，按拓扑层级调度——同层并发（受 {@link DEFAULT_WORKFLOW_CONCURRENCY} 闸门约束），
 * 前序步骤产出经 blackboard 注入后续步骤 prompt；某步失败则其全部下游 fail-closed 跳过（绝不静默续跑）。
 *
 * ## 两条 2026-10-08 增补的能力（按价值筛选后落地，见看板 §8.8）
 *
 * 1. **受控条件执行**（`step.when`）：静态 DAG 之上的分支表达力——「仅当某已依赖步骤处于某终态时才执行」，
 *    **不改拓扑**、不引入环。条件不满足记为 `skipped`（设计内跳过，**不阻断下游**），
 *    与「被上游失败拖死」的 `blocked` 严格区分（后者 fail-closed 传播）。
 * 2. **运行状态持久化 + 断点续跑**（`options.persist` + {@link resume}）：追加式 JSONL 运行日志
 *    （不用 LangGraph 式全量快照，沿用本仓「追加日志 + 游标」哲学）；`resume` 只复用 `done` 步骤的产出，
 *    其余（失败 / 中断 / 跳过）按原顺序重跑并留下 attempt 级留痕。
 *
 * 复用 {@link Agent} 主循环意味着每步自动继承上下文压缩、工具结果外溢、FFI 原生后端等全部既有能力，
 * 本类只负责「DAG 调度 + 条件裁决 + 依赖注入 + 失败传播 + 运行存档」。
 */
export class WorkflowRunner {
  private readonly maxConcurrency: number;

  public constructor(
    private readonly ports: SubagentPortsShape,
    private readonly options: WorkflowRunnerOptions,
    private readonly childRuntime: SubagentExecutionPorts['childRuntime'],
  ) {
    // 非法并发上限 fail-closed：非法值会让闸门永不放行（调用方永久挂起），
    // 故在构造期就拒绝并给出可执行信息，而不是留给 run() 挂死。
    this.maxConcurrency = WorkflowSpecError.requireWorkflowConcurrency(
      options.maxConcurrency,
      DEFAULT_WORKFLOW_CONCURRENCY,
    );
  }

  /**
   * 运行工作流 DAG 直到达成或遇环 / 规格非法 / 失败传播 / 父会话取消。
   *
   * @param def 工作流定义（步骤 DAG + 可选并发上限）。
   * @returns 各步骤结果与整体状态（含 runId；`persist` 开启时可用它 {@link resume}）。
   */
  public async run(def: WorkflowDef): Promise<WorkflowResult> {
    WorkflowGuard.validate(def.steps);
    const maxConcurrency = WorkflowSpecError.requireWorkflowConcurrency(
      def.maxConcurrency,
      this.maxConcurrency,
    );
    const log =
      this.options.persist === true ? new WorkflowRunLog(this.ports.workspaceRoot) : undefined;
    const runId = this.options.runId ?? WorkflowRunLog.newRunId(def.name);
    // 持久化才需要锁：不落盘就没有「两份日志交错」这回事。
    const lock = log === undefined ? undefined : new WorkflowRunLock(this.ports.workspaceRoot);
    lock?.acquire(runId);
    try {
      log?.create(def, runId, maxConcurrency);
      return await this.schedule(def, runId, maxConcurrency, log, undefined);
    } finally {
      lock?.release(runId);
    }
  }

  /**
   * 按最后完成顺序复用依赖仍有效的步骤。挂起和未提交的会话只能通过宿主 recover 继续。
   * 重跑可能再次产生外部副作用，宿主需核实写入结果。
   *
   * @param runId 运行 id（来自上次 {@link run} 的返回值）。
   * @param expectedSpec 可选：调用方手上的规格（用于一致性校验）。
   * @param requireSpecHash 可选（M110/review-r18 P1-2）：调用方预检所读快照的 specHash——
   *   锁内复验与当前存档一致才继续（fail-closed）：预检对象与实际执行的 spec 逐字节绑定，
   *   消除「预检读 S0 / 锁内执行 S1」的混态窗口。
   * @returns 各步骤结果与整体状态。
   * @throws WorkflowSpecError 日志缺失/损坏/哈希不一致/规格非法时抛出。
   */
  public async resume(
    runId: string,
    expectedSpec?: WorkflowDef,
    requireSpecHash?: string,
  ): Promise<WorkflowResult> {
    const log = new WorkflowRunLog(this.ports.workspaceRoot);
    // 锁外只做一次预读（给出更早的规格/损坏错误）；权威状态在锁内重读（scheduleGuarded）。
    const replay = log.read(runId);
    const def = replay.header.spec;
    WorkflowGuard.validate(def.steps);
    if (
      expectedSpec !== undefined &&
      WorkflowRunLog.hashSpec(expectedSpec) !== replay.header.specHash
    ) {
      throw new WorkflowSpecError(
        `runId「${String(runId)}」记录的规格与本次传入的 spec 不一致：拒绝续跑（避免把两次不同定义的产出拼在一起）`,
      );
    }
    return this.scheduleGuarded(runId, replay.header.maxConcurrency, log, expectedSpec, requireSpecHash);
  }

  /**
   * 加锁执行续跑（**跨进程互斥**），并保证退出时释放。
   *
   * 与 `run()` 一样只在持久化路径上加锁；区别是续跑**必须**加锁——它正是「另一个进程可能也在续同一份」
   * 的场景（两个 CLI / CLI 与 serve 并存）。
   *
   * @param def 工作流定义（来自存档）。
   * @param runId 运行 id。
   * @param maxConcurrency 生效并发上限。
   * @param log 运行日志。
   * @param replay 回放状态。
   * @returns 工作流整体结果。
   * @throws WorkflowSpecError 另一存活进程正持有该运行（含持锁 pid/host/时刻）时抛出。
   */
  private async scheduleGuarded(
    runId: string,
    maxConcurrency: number,
    log: WorkflowRunLog,
    expectedSpec?: WorkflowDef,
    requireSpecHash?: string,
  ): Promise<WorkflowResult> {
    const lock = new WorkflowRunLock(this.ports.workspaceRoot);
    lock.acquire(runId);
    try {
      // 2026-11-12 审计 P1：replay 必须在**锁内**读取——锁外读到的可能是另一进程
      // 刚跑完之前的旧状态快照，随后两个进程先后拿锁，各按旧状态把全部未完成步骤
      // 重跑一遍（副作用翻倍）。规格一致性校验同样复验锁内快照。
      const fresh = log.read(runId);
      if (
        expectedSpec !== undefined &&
        WorkflowRunLog.hashSpec(expectedSpec) !== fresh.header.specHash
      ) {
        throw new WorkflowSpecError(
          `runId「${String(runId)}」记录的规格与本次传入的 spec 不一致：拒绝续跑（避免把两次不同定义的产出拼在一起）`,
        );
      }
      // M110/review-r18 P1-2：requireSpecHash 绑定「预检所读快照」与锁内权威快照——
      // 不一致即拒（fail-closed），消除「预检读 S0 / 实际执行 S1」的混态窗口。
      if (requireSpecHash !== undefined && requireSpecHash !== fresh.header.specHash) {
        throw new WorkflowSpecError(
          `runId「${String(runId)}」记录的规格与本次传入的 spec 不一致：拒绝续跑（避免把两次不同定义的产出拼在一起）`,
        );
      }
      // review-r18 P1-2：实际调度**锁内快照**的 spec（而非锁外预读）——被执行的
      // prompts 与锁内 statuses / specHash 复验同源，状态与规格不再可能来自两次不同读。
      return await this.schedule(fresh.header.spec, runId, maxConcurrency, log, fresh);
    } finally {
      lock.release(runId);
    }
  }

  /**
   * 调度主循环：逐层「判定 → 执行 → 记账」，并在每步前后写运行日志。
   *
   * @param def 工作流定义。
   * @param runId 运行 id。
   * @param maxConcurrency 生效的并发上限。
   * @param log 运行日志（未持久化时为 undefined）。
   * @param replay 续跑时的回放状态（新跑为 undefined）。
   * @returns 工作流整体结果。
   */
  private async schedule(
    def: WorkflowDef,
    runId: string,
    maxConcurrency: number,
    log: WorkflowRunLog | undefined,
    replay: WorkflowRunReplay | undefined,
  ): Promise<WorkflowResult> {
    // 构造期已用空步骤列表校验过（见构造函数），此处必须再校验一次真实步骤：
    // 构造期的占位校验不能替代「本次这份定义」的引用完整性检查。
    WorkflowGuard.validate(def.steps);
    const byId = new Map(def.steps.map((step) => [step.id, step]));
    const levels = WorkflowRunner.computeLevels(def.steps);
    const priority =
      this.options.priority === 'spec' ? undefined : WorkflowPriority.rank(def.steps);
    const context: RunContext = {
      bindings: new Map(), replay, steps: byId,
      partial: new Set(), waiting: new Set(),
      runId,
      log,
      attemptBase: replay?.attempts ?? new Map<string, number>(),
    };
    const statuses = new Map<string, WorkflowStepStatus>();
    const blackboard: Record<string, string> = {};
    const results: WorkflowStepResult[] = [];
    const resumed: string[] = [];
    this.replayDone(replay, byId, statuses, blackboard, results, resumed);

    const readOnly = def.steps.every((step) => !WorkflowLayerPolicy.mayWrite(step));
    if (this.options.scheduling !== 'levels' && readOnly && this.options.signal === undefined) {
      await this.scheduleReady(
        def,
        byId,
        statuses,
        blackboard,
        results,
        context,
        maxConcurrency,
        priority,
      );
    } else {
      for (const level of levels) {
        if (this.isCancelled()) {
          this.recordSettled(
            level.map((id) => ({
              id,
              status: 'cancelled' as const,
              error: CANCELLED_BY_PARENT_MESSAGE,
            })),
            statuses,
            results,
            context,
          );
          continue;
        }
        const verdict = WorkflowReadyScheduler.classify(
          new Set(level),
          byId,
          statuses,
          blackboard,
          WorkflowReadyScheduler.blockedReason,
        );
        this.recordSettled(verdict.settled, statuses, results, context);
        if (verdict.runnable.length === 0) {
          continue;
        }
        const limiter = new ConcurrencyLimiter(maxConcurrency);
        const ordered =
          priority === undefined
            ? verdict.runnable
            : WorkflowPriority.order(verdict.runnable, priority);
        const outs = await this.runLayer(ordered, byId, blackboard, limiter, context);
        for (const out of outs) {
          this.recordExecuted(out, statuses, blackboard, results, context);
        }
      }
    }

    const order = new Map(def.steps.map((step, index) => [step.id, index]));
    results.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    // CR3：`ok` 还要排除「截断/熔断/验证失败」——终态可算成功不等于做完了。
    const ok = results.every(
      (entry) => WorkflowStepStatuses.countsAsSuccess(entry.status) && !WorkflowStepResults.isIncomplete(entry),
    );
    log?.appendRunEnd(runId, ok);
    // 派生成本：只汇总有上报的步骤；一步都没上报时保持缺省（不臆造 0）。
    const usageTokens = results.reduce((sum, result) => sum + (result.usageTokens ?? 0), 0);
    return {
      ok, steps: results, blackboard, runId, resumed,
      ...(usageTokens > 0 ? { usageTokens } : {}),
    };
  }

  /**
   * **就绪队列调度**（仅全只读工作流）：取消层屏障，依赖一完成就启动下游。
   *
   * 列表调度：每轮先裁决所有“依赖已终态”的步骤，再按关键路径优先级填满并发槽，
   * 等**任意一个**完成即进入下一轮。全只读 ⇒ 不存在共享工作区写覆盖，去掉屏障是安全的。
   *
   * @param def 工作流定义。
   * @param byId 步骤索引。
   * @param statuses 终态表（就地写入）。
   * @param blackboard 产出黑板（就地写入）。
   * @param results 结果数组（就地追加）。
   * @param context 调度上下文。
   * @param maxConcurrency 并发上限。
   * @param priority 关键路径优先级（`spec` 档为 undefined）。
   * @returns 无返回值。
   */
  private async scheduleReady(
    def: WorkflowDef,
    byId: ReadonlyMap<string, WorkflowStep>,
    statuses: Map<string, WorkflowStepStatus>,
    blackboard: Record<string, string>,
    results: WorkflowStepResult[],
    context: RunContext,
    maxConcurrency: number,
    priority: ReadonlyMap<string, number> | undefined,
  ): Promise<void> {
    const scheduler = new WorkflowReadyScheduler({
      maxConcurrency,
      priority,
      isCancelled: () => this.isCancelled(),
      execute: (id) => this.execute(byId.get(id)!, blackboard, context),
      onSettled: (records) => this.recordSettled(records, statuses, results, context),
      onExecuted: (result) => this.recordExecuted(result, statuses, blackboard, results, context),
      classify: (pending) =>
        WorkflowReadyScheduler.classify(
          pending,
          byId,
          statuses,
          blackboard,
          WorkflowReadyScheduler.blockedReason,
        ),
    });
    await scheduler.run(def.steps.map((step) => step.id).filter((id) => !statuses.has(id)));
  }

  /** 按最后完成顺序复用。依赖尚未被复用，说明它失效或在下游之后重算过。 */
  private replayDone(
    replay: WorkflowRunReplay | undefined,
    byId: ReadonlyMap<string, WorkflowStep>,
    statuses: Map<string, WorkflowStepStatus>,
    blackboard: Record<string, string>,
    results: WorkflowStepResult[],
    resumed: string[],
  ): void {
    if (replay === undefined) {
      return;
    }
    for (const id of replay.statuses.keys()) {
      const step = byId.get(id);
      if (!step || step.dependsOn?.some((dep) => !statuses.has(dep))) {
        if (step && WorkflowLayerPolicy.requiresConfirmedInput(step) && replay.statuses.get(id) === 'done') {
          throw new AttestError(ErrorCode.CONFLICT, `步骤 ${id} 的输入已失效，请核对先前写入后重新安排执行`);
        }
        continue;
      }
      const result = WorkflowStepResults.reused(replay, id);
      if (result === undefined) {
        continue;
      }
      statuses.set(id, 'done');
      resumed.push(id);
      const injected = WorkflowStepResults.blackboardValueOf(result);
      if (injected !== undefined) {
        blackboard[id] = injected;
      }
      results.push(result);
      this.options.onNodeUpdate?.({ id, status: 'done', steps: 0, durationMs: 0 });
    }
  }

  /**
   * 记账「本轮未执行」的步骤（blocked / skipped / cancelled）：写终态、写日志、发节点事件。
   *
   * @param records 待记账项（保序）。
   * @param statuses 终态表（就地写入）。
   * @param results 结果数组（就地追加）。
   * @param context 调度上下文。
   * @returns 无返回值。
   */
  private recordSettled(
    records: readonly {
      readonly id: string;
      readonly status: WorkflowStepStatus;
      readonly error: string;
    }[],
    statuses: Map<string, WorkflowStepStatus>,
    results: WorkflowStepResult[],
    context: RunContext,
  ): void {
    for (const record of records) {
      if (statuses.has(record.id)) {
        continue;
      }
      statuses.set(record.id, record.status);
      this.inheritState(record.id, context.steps?.get(record.id)?.dependsOn, context);
      results.push({
        id: record.id,
        // 2026-12-12 CR5：与 `WorkflowStepStatuses` 同一口径——设计内跳过（`skipped`）算成功。
        // 旧实现只认 `done`，与 `countsAsSuccess` 及 `WorkflowStepResult.ok` 的注释相反。
        ok: WorkflowStepStatuses.countsAsSuccess(record.status),
        status: record.status,
        error: record.error,
        steps: 0,
        durationMs: 0,
      });
      this.options.onNodeUpdate?.({
        id: record.id,
        status: record.status === 'skipped' ? 'skipped' : 'failed',
        error: record.error,
        durationMs: 0,
      });
      context.log?.appendStepEnd(context.runId, {
        id: record.id,
        status: record.status,
        attempt: (context.attemptBase.get(record.id) ?? 0) + 1,
        error: record.error,
        steps: 0,
        durationMs: 0,
      });
    }
  }

  /** 跳过的条件节点同样依赖上游，不能把未确认的输入变成已确认。 */
  private inheritState(id: string, deps: readonly string[] | undefined, context: RunContext): void {
    for (const set of [context.partial, context.waiting]) {
      if (deps?.some((dep) => set.has(dep))) set.add(id);
    }
  }

  /** 写入终态、下游输入和恢复记录。 */
  private recordExecuted(
    out: WorkflowStepResult,
    statuses: Map<string, WorkflowStepStatus>,
    blackboard: Record<string, string>,
    results: WorkflowStepResult[],
    context: RunContext,
  ): void {
    statuses.set(out.id, out.status);
    results.push(out);
    if (out.recovery) context.waiting.add(out.id);
    if (out.status === 'done' && !out.ok) context.partial.add(out.id);
    const blackboardValue = WorkflowStepResults.blackboardValueOf(out);
    if (blackboardValue !== undefined) {
      blackboard[out.id] = blackboardValue;
    }
    context.log?.appendStepEnd(context.runId, {
      id: out.id,
      status: out.status,
      attempt: (context.attemptBase.get(out.id) ?? 0) + 1,
      ...(out.output !== undefined ? { output: out.output } : {}),
      ...(out.error !== undefined ? { error: out.error } : {}),
      steps: out.steps,
      durationMs: out.durationMs,
      ...(out.recovery ? { recovery: out.recovery } : {}),
      ...(out.truncated === true ? { truncated: true } : {}),
      ...(out.aborted === true ? { aborted: true } : {}),
      ...(out.verificationState === undefined ? {} : { verificationState: out.verificationState }),
    });
  }

  /**
   * 父会话是否已取消（未注入取消信号时恒为 false）。
   * @returns 已取消为 true
   */
  private isCancelled(): boolean {
    return this.options.signal?.aborted === true;
  }

  /**
   * 执行一层（同层步骤互不依赖）。**默认并发**，但有一条例外（2026-10-03 第六轮修看板 §8.1）：
   *
   * 工作流步骤**共享父工作区**（本类不建隔离工作树——步骤产出要落在同一工作区供后续步骤使用，
   * 这也是与 `SubagentOrchestrator` 的 worktree 隔离**语义相反**的原因）。于是同层里若有**多个**
   * 步骤都可能写文件（工具视图含写类工具，或未声明 `tools` 即拿到全集），并发执行会互相覆盖同一个文件，
   * 且没有任何冲突检测。这种层一律**退化为串行**：宁可慢一点，也不要产出"结果不可复现"的覆盖竞争。
   * @param runnable 本层待执行步骤 id（已剔除被跳过的）。
   * @param byId 步骤索引。
   * @param blackboard 前序产出黑板（就地写入）。
   * @param limiter 并发闸门（串行档下每次仍经它计量）。
   * @param context 调度上下文（运行日志 + 尝试计数）。
   * @returns 本层各步骤结果（顺序与 `runnable` 一致）。
   */
  private async runLayer(
    runnable: readonly string[],
    byId: ReadonlyMap<string, WorkflowStep>,
    blackboard: Record<string, string>,
    limiter: ConcurrencyLimiter,
    context: RunContext,
  ): Promise<readonly WorkflowStepResult[]> {
    const steps = runnable
      .map((id) => byId.get(id)!)
      .filter((s): s is WorkflowStep => s !== undefined);
    const parallel = this.independentWorkspaces(steps, context) || !WorkflowLayerPolicy.shouldSerialize(steps);
    if (!parallel) {
      if (runnable.length > 1) {
        log.warn('workflow.layer.serialized', {
          steps: [...runnable],
          hint: `同层存在多个可能写文件的步骤且工作区共享 ⇒ 退化为串行，避免并发覆盖同一文件`,
        });
      }
      const serial: WorkflowStepResult[] = [];
      for (const id of runnable) {
        serial.push(await limiter.run(() => this.execute(byId.get(id)!, blackboard, context)));
      }
      return serial;
    }
    return Promise.all(
      runnable.map((id) => limiter.run(() => this.execute(byId.get(id)!, blackboard, context))),
    );
  }

  /** 待裁决的步骤不能自动重放原动作。 */
  private async execute(
    step: WorkflowStep,
    blackboard: Record<string, string>,
    context: RunContext,
  ): Promise<WorkflowStepResult> {
    const startedAt = Date.now();
    const recovery = context.replay?.recovery?.get(step.id);
    const stepPrompt = this.promptFor(step, blackboard);
    const inputHash = createHash('sha256').update(stepPrompt).digest('hex');
    const deps = step.dependsOn ?? [];
    this.inheritState(step.id, deps, context);
    const writes = WorkflowLayerPolicy.requiresConfirmedInput(step);
    if (context.waiting.has(step.id) || (context.partial.has(step.id) && writes)) {
      const failure = WorkflowStepResults.failed(step, '上游结果未确认，禁止继续执行该步骤', startedAt, this.options.onNodeUpdate);
      return recovery ? { ...failure, recovery } : failure;
    }
    const checkWrite = !recovery && writes &&
      (context.replay?.started?.has(step.id) || context.replay?.statuses.get(step.id) === 'done');
    const prior = context.replay?.inputHashes?.get(step.id);
    if (checkWrite && prior !== undefined && prior !== inputHash) {
      return WorkflowStepResults.failed(step, '待核对写入的输入已变化，请先核对旧回执', startedAt, this.options.onNodeUpdate);
    }
    const key = createHash('sha256').update(JSON.stringify([context.runId, step.id, inputHash])).digest('hex');
    this.options.onNodeUpdate?.({ id: step.id, status: 'running' });
    context.log?.appendStepStart(context.runId, step.id, (context.attemptBase.get(step.id) ?? 0) + 1, inputHash);
    const binding = this.bindingOf(step, context);
    const attempts = recovery || checkWrite ? 1 : Math.max(1, Math.min(5, Math.floor(step.maxAttempts ?? 1)));
    let snapshot: WorkflowWriteSnapshot | undefined;
    let lastError = `步骤未执行`;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const controller = new AbortController();
      const parent = this.options.signal;
      const forward = (): void => controller.abort(parent?.reason);
      if (parent?.aborted === true) controller.abort(parent.reason);
      else parent?.addEventListener('abort', forward, { once: true });
      let timedOut = false;
      const timer =
        step.timeoutMs !== undefined && step.timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              controller.abort('timeout');
            }, step.timeoutMs)
          : undefined;
      try {
        const bridge = new SubagentEventBridge();
        if (recovery && recovery.inputHash !== inputHash && (deps.length || recovery.inputHash !== undefined)) {
          throw new AttestError(ErrorCode.CONFLICT, '挂起步骤输入已变化或无法核对，请宿主确认旧会话');
        }
        if (recovery && !binding?.recover) throw new AttestError(ErrorCode.NOT_READY, '等待宿主恢复会话，禁止自动重跑');
        if (checkWrite && !binding?.reconcile) throw new AttestError(ErrorCode.CONFLICT, '上次写入结果未知，请宿主核对后再恢复');
        const previous = checkWrite ? await binding!.reconcile!(stepPrompt, controller.signal, key) : 'retry';
        if (checkWrite) controller.signal.throwIfAborted();
        if (!recovery && previous === 'retry' && step.rollbackOnFailure && step.writes?.length) {
          snapshot ??= WorkflowWriteSnapshot.capture(binding?.workspaceRoot ?? this.ports.workspaceRoot, step.writes);
        }
        const outcome = recovery ? await binding!.recover!(recovery.sessionId, controller.signal)
          : previous !== 'retry' ? previous : binding ? await binding.execute(stepPrompt, controller.signal, key)
          : await this.defaultStep(step, stepPrompt, bridge, controller.signal);
        if (recovery && outcome.sessionId !== recovery.sessionId) throw new AttestError(ErrorCode.CONFLICT, '恢复会话不匹配');
        if (timedOut) {
          throw new AttestError(ErrorCode.TIMEOUT, `步骤超时（${String(step.timeoutMs)}ms，已中止）`);
        }
        const result = WorkflowStepResults.done(step, outcome, startedAt, this.options.onNodeUpdate);
        return result.recovery ? { ...result, recovery: { ...result.recovery, inputHash } } : result;
      } catch (error) {
        lastError = timedOut
          ? `步骤超时（${String(step.timeoutMs)}ms，已中止）`
          : error instanceof Error
            ? error.message
            : String(error);
        if (attempt >= attempts || parent?.aborted === true) break;
        log.warn('workflow.step.retry', {
          stepId: step.id,
          attempt,
          error: lastError,
        });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        parent?.removeEventListener('abort', forward);
      }
    }
    if (snapshot !== undefined) {
      const report = snapshot.restore();
      // R4/p09-4：`restored` 只计真正恢复的文件；跳过项（目录/通配符/越界/失败）如实入日志，
      // 不再让「files: 0, restored: 0」这种无声回滚冒充成功。
      log.warn('workflow.step.rollback', {
        stepId: step.id,
        files: snapshot.size,
        restored: report.restored,
        skipped: report.skipped,
      });
    }
    const failure = WorkflowStepResults.failed(step, lastError, startedAt, this.options.onNodeUpdate);
    return recovery ? { ...failure, recovery } : failure;
  }

  /** Resolve and retain the host's canonical workspace for this step/run. */
  private bindingOf(step: WorkflowStep, context: RunContext): WorkflowStepBinding | undefined {
    if (this.options.bindStep === undefined) return undefined;
    let binding = context.bindings.get(step.id);
    if (binding === undefined) {
      const supplied = this.options.bindStep(step, context.runId);
      binding = { workspaceRoot: realpathSync(supplied.workspaceRoot),
        ...(supplied.reconcile ? { reconcile: supplied.reconcile.bind(supplied) } : {}),
        ...(supplied.recover ? { recover: supplied.recover.bind(supplied) } : {}),
        execute: supplied.execute.bind(supplied) };
      context.bindings.set(step.id, binding);
    }
    return binding;
  }

  /** Different workspaces may run concurrently only when neither contains the other. */
  private independentWorkspaces(steps: readonly WorkflowStep[], context: RunContext): boolean {
    if (this.options.bindStep === undefined) return false;
    const roots = steps.map((step) => this.bindingOf(step, context)!.workspaceRoot
      .replaceAll('\\', '/').replace(/\/+$/, '')).map((root) => process.platform === 'win32' ? root.toLowerCase() : root);
    for (const [index, root] of roots.entries()) {
      if (roots.slice(0, index).some((other) => root === other || root.startsWith(other + '/') || other.startsWith(root + '/'))) return false;
    }
    return true;
  }

  /** Preserve the original shared-workspace execution when no host binding is supplied. */
  private async defaultStep(step: WorkflowStep, prompt: string, bridge: SubagentEventBridge, signal: AbortSignal): Promise<AgentResult> {
    const runtime = this.childRuntime.build(this.ports, this.toolViewOf(step), bridge,
      this.ports.maxSteps, signal, prompt);
    try {
      return await new Agent(runtime).runTask(prompt);
    } finally {
      // 2026-12-12 CR P1-5：workflow 步骤运行时的自建存储句柄随步骤结束释放。
      await runtime.dispose?.();
    }
  }

  /**
   * 构造带前序产出的提示词。
   * @param step 当前步骤
   * @param blackboard 前序产出（仅取 dependsOn 引用的条目）
   * @returns 注入依赖产出后的提示词
   */
  private promptFor(step: WorkflowStep, blackboard: Record<string, string>): string {
    const deps = step.dependsOn ?? [];
    if (deps.length === 0) {
      return step.prompt;
    }
    // 2026-11-07 审计 P1-56：前序产出是不可信文本（子回合可能读了网页/外部内容），
    // 直接拼进下游 prompt 等于把间接提示注入传下去。逐条过确定性注入扫描，命中即隔离。
    const context = deps
      .map((dep) =>
        HarnessTexts.workflow('dependencyBlock', {
          dep,
          text: WorkflowRunner.sanitizeUpstream(
            blackboard[dep] ?? HarnessTexts.workflow('noUpstreamOutput'),
          ),
        }),
      )
      .join('\n\n');
    return `${step.prompt}\n\n${HarnessTexts.workflow('stepContextHeader')}\n${context}`;
  }

  /**
   * 下游 prompt 的前序产出消毒：疑似指令注入整段隔离，正常文本原样返回。
   * @param text 前序步骤产出。
   * @returns 可安全拼接的文本。
   */
  private static sanitizeUpstream(text: string): string {
    const scan = PromptInjectionGuard.scanForInjection(text, 'unknown');
    return scan.blocked
      ? HarnessTexts.workflow('upstreamIsolated')
      : text;
  }

  /**
   * 把工作流步骤投给模型可读的工具视图（隐藏实现细节，仅暴露名称/意图）。
   *
   * 递归口径单一来源 `RECURSION_TOOL_NAMES`（2026-11-01 收口）：此前只剔
   * run_workflow/run_goal/subagent，步骤里仍可经 run_plan/delegate/a2a_delegate 再起执行回合。
   * @param step 工作流步骤
   * @returns 单行摘要文本
   */
  private toolViewOf(step: WorkflowStep): ToolSubset {
    const names = step.tools ?? this.ports.tools.list().map((definition) => definition.name);
    const allowed = new Set(names.filter((name) => !RECURSION_TOOL_NAMES.has(name)));
    return new ToolSubset(this.ports.tools, allowed);
  }

  /**
   * @beta
   * 拓扑分层（Kahn 算法）：返回按依赖顺序排列的层级（同层步骤互不依赖，可并发）。
   * 存在环时抛 {@link WorkflowCycleError}（fail-closed，不偷偷按错误顺序跑）。
   */
  public static computeLevels(steps: readonly WorkflowStep[]): readonly (readonly string[])[] {
    const byId = new Map(steps.map((step) => [step.id, step]));
    if (new Set(steps.map((step) => step.id)).size !== steps.length) {
      const seen = new Set<string>();
      const dupes = new Set<string>();
      for (const step of steps) {
        if (seen.has(step.id)) dupes.add(step.id);
        seen.add(step.id);
      }
      throw new WorkflowCycleError(`步骤 id 重复：${String([...dupes].join(`、`))}`);
    }
    const indegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const step of steps) {
      indegree.set(step.id, step.dependsOn?.length ?? 0);
      for (const dep of step.dependsOn ?? []) {
        if (!byId.has(dep)) {
          throw new WorkflowCycleError(
            `步骤「${String(step.id)}」依赖不存在的步骤「${String(dep)}」（可用步骤：${String([...byId.keys()].join(`、`))}）`,
          );
        }
        dependents.set(dep, [...(dependents.get(dep) ?? []), step.id]);
      }
    }
    const levels: string[][] = [];
    let current = steps
      .filter((step) => (step.dependsOn?.length ?? 0) === 0)
      .map((step) => step.id);
    // 种子层（无依赖的起点）同样计入已访问，否则会漏算导致误判成环。
    const visited = new Set<string>(current);
    while (current.length > 0) {
      levels.push(current);
      const next: string[] = [];
      for (const id of current) {
        for (const dependent of dependents.get(id) ?? []) {
          const remaining = (indegree.get(dependent) ?? 0) - 1;
          indegree.set(dependent, remaining);
          if (remaining === 0 && !visited.has(dependent)) {
            visited.add(dependent);
            next.push(dependent);
          }
        }
      }
      current = next;
    }
    if (visited.size !== steps.length) {
      const stuck = steps.filter((step) => !visited.has(step.id)).map((step) => step.id);
      throw new WorkflowCycleError(
        `依赖成环，无法排序的步骤：${String(stuck.join(`、`))}（请检查这些步骤之间的 dependsOn）`,
      );
    }
    return levels;
  }
}

export { WorkflowCycleError,WorkflowSpecError };
