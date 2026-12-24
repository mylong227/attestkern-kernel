/**
 * ToolScheduler（Agent Loop V2 工具并行调度，工具并行调度 的
 * 工具级门控 + 本实现 有界并行池 的有界池与互斥屏障，无第三方依赖）。
 *
 * 语义：
 *  - 并行能力是**工具级静态声明**（parallelCapable），不做调用间数据依赖分析
 *    （本实现同样不做——静态声明已覆盖绝大多数安全并行场景）。
 *  - 连续的并行安全调用组成并行批（有界池 maxParallel，默认 8）；
 *    遇到非并行安全调用（写类/副作用类）形成屏障：先排空当前并行批，再串行执行。
 *    这保证「读读并行、写前全静、写后串行」的保守安全序。
 *  - 结果严格按 model-order 提交（与请求顺序一致），上层无需重排。
 *  - 单个工具抛异常被捕获并转为 failed ToolResult，绝不连累同批其他工具
 *    （与 StepRunner 既有行为对齐）。
 */
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { ArrayAt } from '../../../foundation/arrayAt.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { MUTATING_TOOLS } from '../toolGate.ts';
import { CancelledError } from '../../../foundation/cancelledError.ts';
import { ApprovalSuspendedError } from '../../../contracts/errors/approvalSuspendedError.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import type { ToolExecutor } from "./toolScheduler/toolExecutor.ts";
export type { ScheduledResult } from "./toolScheduler/scheduledResult.ts";
export type { ToolExecutor } from "./toolScheduler/toolExecutor.ts";
export type { ToolSchedulerOptions } from "./toolScheduler/toolSchedulerOptions.ts";

import type { ScheduledResult } from "./toolScheduler/scheduledResult.ts";
import type { ToolSchedulerOptions } from "./toolScheduler/toolSchedulerOptions.ts";

/** 保守内置判定：名字含写类动词/写类工具名单则必须串行（调度器缺省 parallelCapable）。 */
const SERIAL_PATTERNS = [
  'write',
  'apply',
  'edit',
  'delete',
  'remove',
  'mkdir',
  'move',
  'rename',
  'commit',
  'install',
  'bash',
  'shell',
  'exec',
  'run_',
  'subagent',
  'delegate',
  'goal',
  'workflow',
];

export class ToolScheduler {
  /** 并行批最大并发（下限 1，默认 8）。 */
  private readonly maxParallel: number;
  /** 工具并行安全判定（缺省用 SERIAL_PATTERNS 保守内置策略）。 */
  private readonly parallelCapable: (toolName: string) => boolean;

  public constructor(options: ToolSchedulerOptions = {}) {
    this.maxParallel = Math.max(1, options.maxParallel ?? 8);
    this.parallelCapable = options.parallelCapable ?? ToolScheduler.defaultParallelCapable;
  }

  /**
   * 调度执行一批工具调用：连续并行安全调用并行化（有界池），写类形成屏障串行。
   * 返回结果与输入同序（model-order），上层按序记录即可。
   * @param calls 模型本步发出的全部工具调用。
   * @param execute 单调用执行器（StepRunner.runToolCall 抽象）。
   * @param signal 会话取消信号（可选）：取消后**不再派发**新调用（在飞调用自行收尾）。
   * @returns 与输入同序的调度结果数组（失败已转为 failed ToolResult）。
   */
  public async run(
    calls: readonly ToolCall[],
    execute: ToolExecutor,
    signal?: AbortSignal | undefined,
  ): Promise<readonly ScheduledResult[]> {
    const results = new Array<ScheduledResult | undefined>(calls.length);
    let i = 0;
    while (i < calls.length) {
      if (this.parallelCapable(ArrayAt.at(calls, i).name)) {
        // 收集连续的并行安全调用为一批（有界：批内再按 maxParallel 滚动并发）。
        let j = i;
        while (j < calls.length && this.parallelCapable(ArrayAt.at(calls, j).name)) {
          j += 1;
        }
        await this.runParallelBatch(calls, i, j, execute, results, signal);
        i = j;
      } else {
        // 屏障：此刻必然没有在飞任务（并行批已在上方 await 排空），直接串行执行。
        ToolScheduler.throwIfCancelled(signal);
        results[i] = {
          call: ArrayAt.at(calls, i),
          result: await ToolScheduler.safeExecute(ArrayAt.at(calls, i), execute),
        };
        i += 1;
      }
    }
    return results.map(
      (r, idx) =>
        // 结构不可达：results 按输入长度预分配并在成功路径全量填充；遗漏兜底只为类型收窄。
        /* v8 ignore next 4 */
        r ?? {
          call: ArrayAt.at(calls, idx),
          result: ToolScheduler.failedResult(ArrayAt.at(calls, idx), new Error(`调度遗漏`)),
        },
    );
  }

  /**
   * 有界并发执行 [from, to) 区间的并行安全调用；Promise.allSettled 保序收齐。
   * @param calls 全部工具调用（本批取 [from, to) 区间）。
   * @param from 批起始下标（含）。
   * @param to 批结束下标（不含）。
   * @param execute 单调用执行器。
   * @param results 结果写回数组（按下标就地填充，保证 model-order）。
   * @returns 无返回值。
   */
  private async runParallelBatch(
    calls: readonly ToolCall[],
    from: number,
    to: number,
    execute: ToolExecutor,
    results: (ScheduledResult | undefined)[],
    signal: AbortSignal | undefined,
  ): Promise<void> {
    let cursor = from;
    const workers: Promise<void>[] = [];
    for (let w = 0; w < Math.min(this.maxParallel, to - from); w++) {
      workers.push(
        (async () => {
          while (cursor < to) {
            // 2026-11-11 审计 P2：批内一个调用被取消后，其余 worker 不得继续取活
            // （旧实现 cursor 照推，排队中的读/网络调用仍会过门禁、拿审批、产生副作用）。
            ToolScheduler.throwIfCancelled(signal);
            const idx = cursor;
            cursor += 1;
            results[idx] = {
              call: ArrayAt.at(calls, idx),
              result: await ToolScheduler.safeExecute(ArrayAt.at(calls, idx), execute),
            };
          }
        })(),
      );
    }
    // allSettled 而非 all：一个取消不应留下未处理的 worker 拒绝；全部排空后再抛。
    // 并行批内**多个调用可能同时挂起审批**（两个并行安全工具都等到超时）：只抛第一个
    // 会让其余挂起项的 resumeToken 永久丢失，宿主再也无法批准它们。先把全部挂起项收齐，
    // 合并成一个带 pendingRequests 列表的挂起异常；取消优先于挂起（回合已在停止）。
    const settled = await Promise.allSettled(workers);
    const suspensions: ApprovalSuspendedError[] = [];
    for (const entry of settled) {
      if (entry.status !== 'rejected') continue;
      if (!ApprovalSuspendedError.is(entry.reason)) {
        throw entry.reason;
      }
      suspensions.push(entry.reason as ApprovalSuspendedError);
    }
    if (suspensions.length === 1) {
      throw suspensions[0] as ApprovalSuspendedError;
    }
    if (suspensions.length > 1) {
      const [first, ...rest] = suspensions as [ApprovalSuspendedError, ...ApprovalSuspendedError[]];
      throw new ApprovalSuspendedError(
        first.pendingRequest,
        [...first.pendingRequests.slice(1), ...rest.flatMap((error) => error.pendingRequests)],
      );
    }
  }

  /**
   * 保守内置判定：**写类（`MUTATING_TOOLS`）一律串行**；其余工具名含写类模式词亦串行。
   *
   * 2026-09-22 修（审计 P2）：原实现只看名字子串黑名单，于是 `rollback` / `checkpoint` / `remember`
   * 这类**不在黑名单但确实有副作用**的工具被判为可并行——实测 `rollback | read_file | remember`
   * 同批并发，与模块头「写类形成屏障」的契约直接矛盾，也与 `MUTATING_TOOLS` 口径漂移。
   * 现以 `MUTATING_TOOLS` 为**单一真相**，名字模式仅作未知/第三方工具的兜底。
   * @param toolName 工具名称
   * @returns 是否可并行（只读/无共享可变状态）
   */
  private static defaultParallelCapable(toolName: string): boolean {
    if (MUTATING_TOOLS.has(toolName)) {
      return false;
    }
    const lower = toolName.toLowerCase();
    return !SERIAL_PATTERNS.some((p) => lower.includes(p));
  }

  /**
   * 取消断言：signal 已取消即抛结构化取消异常（与 `StepExecutionGuard` 共用同一实现）。
   * @param signal 取消信号（可选）。
   * @returns 无返回值；已取消时抛 CancelledError。
   */
  private static throwIfCancelled(signal: AbortSignal | undefined): void {
    StepCancellation.throwIfCancelled(signal);
  }

  /**
   * 构造 failed ToolResult（工具执行抛异常时兜底，不连累同批其他调用）。
   * @param call 原工具调用（用于回填 callId）
   * @param err 捕获到的异常
   * @returns 转为失败的 ToolResult
   */
  private static failedResult(call: ToolCall, err: unknown): ToolResult {
    const message = ErrorMessage.of(err);
    return { callId: call.id, ok: false, error: message };
  }

  /**
   * 安全执行单个工具调用：异常被捕获并转为 failed ToolResult（有界池工作协程专用）。
   *
   * 2026-11-08 审计 P2：取消判定与 {@link ToolExecutionGuard} 逐字重复，已收敛到
   * `CancelledError.is`；本类不再保留私有 isCancellation 副本（同名判据见
   * `scripts/planCheck.mjs` 的 m10-cancel-propagation，行为未变）。
   * @param call 待执行的工具调用
   * @param execute 单调用执行器
   * @returns 执行结果或失败兜底结果
   */
  private static async safeExecute(call: ToolCall, execute: ToolExecutor): Promise<ToolResult> {
    try {
      return await execute(call);
    } catch (err) {
      // 取消不是「工具失败」：必须穿透调度器，让 TurnRunner/Agent 走取消收尾
      // （否则工具批会把取消记录成一条失败结果，回合继续跑）。
      // 2026-11-08 审计 P2：取消判定收敛到 `CancelledError.is`（本类此前的 isCancellation 副本已删）。
      if (CancelledError.is(err) || ApprovalSuspendedError.is(err)) throw err;
      return ToolScheduler.failedResult(call, err);
    }
  }
}
