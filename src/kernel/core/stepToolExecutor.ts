import type { ToolContext, ToolCall, ToolResult } from '../../contracts/ports/tool/tool.ts';
import { ToolGate, MUTATING_TOOLS, REPO_MAP_INVALIDATING_TOOLS } from './toolGate.ts';
import type { ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import { ToolResourceGate } from './toolResourceGate.ts';
import { LockError } from '../util/concurrency/lockError.ts';
import { ToolScheduler } from './loop/toolScheduler.ts';
import { CancelledError } from './loop/cancelledError.ts';
import { SandboxDenial } from '../security/sandboxDenial.ts';
import { PromptInjectionGuard } from '../security/promptInjectionGuard.ts';
import {
  EnforcementModeResolver,
  type EnforcementMode,
} from '../security/enforcementModeResolver.ts';
import { ToolOutputTrust } from '../security/toolOutputTrust.ts';
import { ProvenanceTracker } from '../security/provenanceTracker.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { log } from '../util/logger.ts';
import { SecretRedactor } from '../util/secretRedactor.ts';
import { SupervisorHealthSignal } from '../supervisor/supervisorHealthSignal.ts';
import type { StepRunnerDeps } from './stepTypes.ts';

/**
 * 暂存记录动作（m6-replay-deterministic）：闭包 + 类别标记。
 * kind 供成功回滚的墓碑过滤（tool_call/tool_result 丢弃，只落 rollback）。
 */
interface StagedRecord {
  readonly kind: 'toolCall' | 'toolResult' | 'rollback';
  readonly run: () => void;
}

/**
 * 单步「工具执行」协作者（从 `StepRunner` 按职责缝抽出，P6.3 上帝类收口）。
 *
 * 职责单一：把模型本步发出的工具调用，按
 * **门禁 → pre 钩子 → （native FFI | JS）执行 → post 钩子 → 结果记录** 的固定链路落地。
 *
 * 四条不可动的行为约束（抽类时逐字保留，均有实测背景）：
 *  1. `pre` 钩子必须先于任何执行路径——放到执行之后会退化为事后通知，既拦不住也记不准；
 *  2. 工具链路任何环节抛错都**绝不回退重跑**（原生已执行成功后再回退 JS 会双写），
 *     且必须**补录失败 tool_result**——见 {@link StepToolExecutor.runToolCall}；
 *  3. native 路径与 JS 路径的「记录 / post 钩子」顺序不同（native 先记录后 post、
 *     JS 先 post 后记录），且写类工具成功后都要失效 repo-map 缓存；
 *  4. 每个 `tool_call` 事件都必须在同一批内落下配对的 `tool_result`——
 *     缺一条就会投影出「未被 `tool` 消息响应的 `assistant(tool_calls)`」，上游
 *     OpenAI/DeepSeek 兼容端点直接 HTTP 400（wire 层硬要求）。
 */
export class StepToolExecutor {
  /**
   * 可安全重试的**只读**工具（2026-10-28，A3-lite）。
   *
   * 只重试「重放无副作用」的读类工具；写类/shell/编排入口一律一次到位——把有副作用的
   * 调用重试一次，等于给双写开后门。网络瞬态失败最容易命中的正是读类（web_fetch/grep）。
   */
  private static readonly RETRYABLE_TOOLS: ReadonlySet<string> = new Set([
    TOOL_NAMES.readFile,
    TOOL_NAMES.listDir,
    TOOL_NAMES.glob,
    TOOL_NAMES.grep,
    TOOL_NAMES.webFetch,
    TOOL_NAMES.webSearch,
    TOOL_NAMES.memorySearch,
    TOOL_NAMES.recall,
  ]);
  /** 工具门禁（审批 + 沙箱 + 计划态 + 监督否决）：native 与 JS 路径共用。 */
  private readonly gate: ToolGatePort;
  /** 工具并行调度器（V2）：读类并行、写类屏障、model-order 提交。 */
  private readonly scheduler: ToolScheduler;
  /**
   * 工具级资源域闸（2026-10-28，BLOCKERS §5）：跨会话互斥浏览器等宿主资源。
   * 组合根注入进程级单例（全会话共享锁表）；缺省自建仅出现在手动/测试构造形态——
   * 此时锁表退化为会话内有效，跨会话互斥由组合根装配保证。
   */
  private readonly resourceGate: ToolResourceGatePort;
  /** 本回合的不可信来源追踪（SEC-03）：只在开启时生效。 */
  private provenance: ProvenanceTracker | undefined;
  /** 来源追踪模式（off/shadow/enforce；shadow 只记录不拦）。 */
  private provenanceMode: EnforcementMode = 'off';
  /**
   * 毒工具阈值（M19-d）：同一工具**连续**执行失败达到该值，下一步的上下文动态尾段
   * 注入结构化诊断提示——把「坏工具」从自由文本失败升级为模型可据此改道的信号，
   * 避免模型在坏工具上原样重试烧光步预算。门禁拒绝/参数解析失败不计入（那是策略与
   * 模型参数问题，不是工具故障）；任一次成功即清零。
   */
  private static readonly POISON_THRESHOLD = 3;
  private readonly poisonStreak = new Map<string, { count: number; lastError: string }>();
  /**
   * 看门狗缺省毫秒（M19-e）：10 分钟——远超任何在册工具的正常耗时（shell/web 自带更短
   * 超时），只兜「完全挂死」；`toolCallTimeoutMs: 0` 可显式关闭。
   */
  private static readonly DEFAULT_TOOL_CALL_TIMEOUT_MS = 600_000;
  /**
   * 批级事件暂存（m6-replay-deterministic）：按 callId 收集本批的记录动作，
   * 批结束由 {@link run} 按**模型调用序** flush。动作以标记闭包表示（kind 供
   * 成功回滚的墓碑过滤），`run()` 的 finally 会清空，绝不跨批泄漏。
   */
  private readonly staged = new Map<string, StagedRecord[]>();

  /** 暂存一条记录动作（同一调用的动作保持发生序）。 */
  private stage(callId: string, record: StagedRecord): void {
    const list = this.staged.get(callId);
    if (list === undefined) {
      this.staged.set(callId, [record]);
    } else {
      list.push(record);
    }
  }

  /**
   * 按模型调用序 flush 单个调用的全部暂存动作。
   * 成功回滚例外：截断已发生，`tool_call` 前驱不存在——只落墓碑（kind='rollback'），
   * 其余动作丢弃（与 {@link recordRollbackTombstone} 的契约一致）。
   * @param call 模型发出的调用（flush 键）。
   * @param ok 该调用的最终结果（成功回滚判定用）。
   * @returns 无返回值。
   */
  private flushStaged(call: ToolCall, ok: boolean): void {
    const actions = this.staged.get(call.id);
    if (actions === undefined) return;
    this.staged.delete(call.id);
    const tombstoneOnly = call.name === TOOL_NAMES.rollback && ok;
    for (const action of actions) {
      if (tombstoneOnly && action.kind !== 'rollback') continue;
      action.run();
    }
  }

  /**
   * @param deps 单步依赖契约（此处消费门禁相关字段：gate / approvals / sandbox / escalation /
   *   elevatedSandbox / tools / native / hooks / spiller / supervisor / promptInjectionGuard / workspaceRoot）。
   */
  public constructor(private readonly deps: StepRunnerDeps) {
    this.gate =
      deps.gate ??
      new ToolGate(
        deps.approvals,
        deps.sandbox,
        undefined,
        false,
        deps.escalation,
        deps.elevatedSandbox,
      );
    this.scheduler = new ToolScheduler();
    this.resourceGate = deps.toolResourceGate ?? new ToolResourceGate();
    // (P4 升档) 注入护栏阈值覆盖**不再写进 ToolOutputTrust 的静态字段**（2026-11-07 审计 P0：
    // 静态整体替换会让并发会话互相清回基线）。阈值随每次扫描显式传入，见 guardInjection。
  }

  /**
   * 执行本步全部工具调用（V2）：经 ToolScheduler 调度——读类并行（有界池）、
   * 写类屏障串行、结果按 model-order 提交。单工具执行/记录逻辑不变
   * （`runToolCall` 内部已自行记录结果，此处返回占位值仅为满足调度器签名，
   * ScheduledResult 不被消费）。
   *
   * @param calls 模型本步发出的工具调用（非空）。
   * @param context 工具上下文（含 sessionId）。
   * @returns 全部工具调用执行完毕后的 Promise（单个工具失败不抛出，已记录为失败结果）。
   */
  public async run(calls: readonly ToolCall[], context: ToolContext): Promise<void> {
    // V2 取消传播：本会话取消令牌的 AbortSignal 必须随工具上下文下传，否则长任务工具
    // （subagent / run_workflow / run_goal）无从得知父已取消，会继续派生并烧 token。
    const toolContext = this.withCancelSignal(context);
    const raw = process.env.OMNI_PROVENANCE_GUARD;
    this.provenanceMode =
      raw === undefined || raw === ''
        ? 'off'
        : raw === '1' || raw === 'true'
          ? 'enforce'
          : raw === '0' || raw === 'false'
            ? 'off'
            : EnforcementModeResolver.modeOf(raw);
    this.provenance = EnforcementModeResolver.observes(this.provenanceMode)
      ? ProvenanceTracker.fromEvents(this.deps.recorder.allEvents())
      : undefined;
    try {
      const results = await this.scheduler.run(calls, async (call) => {
        const ok = await this.runToolCall(call, toolContext);
        return { callId: call.id, ok };
      });
      // 事件按模型调用序落盘（m6-replay-deterministic，2026-11-03 盘点 MAJOR 修复）：
      // 并行批内各调用的事件此前在完成瞬间落盘，物理顺序=完成序——同一步重放不可
      // 字节复现，审计面无法复核「模型给出的调用序」。现改为：执行中的全部记录动作
      // 先暂存（stage），批结束（调度器已按 model-order 收齐结果）后按该序 flush；
      // 同一调用的动作保持发生序。完成序降级为日志字段，不再决定事件物理顺序。
      for (const scheduled of results) {
        this.flushStaged(scheduled.call, scheduled.result.ok);
      }
    } finally {
      // 异常安全：任何出口都不得把暂存动作泄漏到下一批（泄漏=事件重复落盘）。
      this.staged.clear();
    }
  }

  /**
   * 把本步的取消信号注入工具上下文（V2 取消传播）。
   *
   * Agent 构造的工具上下文只带 sessionId/workspaceRoot，而取消信号在 `StepRunnerDeps.signal`
   * 上——两者在此汇合：工具层因此拿到「本会话取消令牌的 AbortSignal」，可把它下传子代。
   *
   * @param context 本步工具上下文
   * @returns 带取消信号的上下文；未注入信号或调用方已自带信号时原样返回
   */
  private withCancelSignal(context: ToolContext): ToolContext {
    const signal = this.deps.signal;
    if (signal === undefined || context.signal !== undefined) {
      return context;
    }
    return { ...context, signal };
  }

  /**
   * SEC-03：写类工具参数是否命中外部不可信来源片段；命中时记录配对拒绝事件。
   * @param call 工具调用。
   * @returns 命中并已记录拒绝时为 true。
   */
  private blockedByProvenance(call: ToolCall): boolean {
    if (
      this.provenance === undefined ||
      !MUTATING_TOOLS.has(call.name) ||
      !this.provenance.isTainted(call.arguments)
    ) {
      return false;
    }
    if (this.provenanceMode === 'shadow') {
      // shadow：跑检测、留证据，但原样放行（不伪造 tool_call/tool_result 配对）。
      log.warn('tool.provenance.shadow_blocked', { tool: call.name, callId: call.id });
      return false;
    }
    const reason =
      'SEC-03 来源追踪：该写类工具参数包含外部不可信工具输出片段，已拒绝（OMNI_PROVENANCE_GUARD=enforce）。';
    log.warn('tool.provenance.blocked', { tool: call.name, callId: call.id });
    this.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    this.stage(call.id, {
      kind: 'toolResult',
      run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
    });
    return true;
  }

  /**
   * 调用门禁端口，并把「门禁自身异常」收敛为 fail-closed 的拒绝结果。
   *
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 放行时 undefined；拒绝或门禁异常时为带原因的失败结果。
   */
  private async gateWithPairing(
    call: ToolCall,
    sessionId: string,
  ): Promise<ToolResult | undefined> {
    try {
      return await this.gate.gate(call, sessionId);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log.warn('tool.gate.error', { tool: call.name, callId: call.id, error: detail });
      return {
        callId: call.id,
        ok: false,
        error: `工具门禁异常，已按 fail-closed 拒绝执行：${detail}`,
        errorCode: 'policy-denial',
      };
    }
  }

  /**
   * 执行单个工具调用（审批 → 沙箱 → pre 钩子 → 执行 → post 钩子）。
   *
   * **配对不变量**：本方法一旦落下 `tool_call` 事件，就保证在同一批内落下配对的
   * `tool_result`（成功结果、门禁拒绝、或本方法兜底的失败结果三选一）。此前
   * `pre` 钩子/记录环节抛出的异常会被 {@link ToolScheduler} 的 `safeExecute` 转成
   * `failed ToolResult`，而调用点**丢弃返回值** ⇒ 事件日志留下孤儿 `tool_call`：
   * 投影出的 `assistant(tool_calls)` 含未被响应的 `tool_call_id`，上游端点 HTTP 400。
   *
   * **绝不回退重跑**：原生后端一旦「执行成功」（`runTool` 正常返回），此后记录/钩子
   * 再抛错也**不**回退 JS 路径——否则原生 + JS 各跑一次，写类工具双写、shell 双跑。
   *
   * @param call 单个工具调用。
   * @param context 工具上下文。
   * @returns 该调用是否成功（门禁拒绝、执行失败、链路异常均为 false）。
   */
  private async runToolCall(call: ToolCall, context: ToolContext): Promise<boolean> {
    // 2026-10-28：模型给的参数 JSON 不可修复 ⇒ **在一切门禁之前拒绝**，并补配对失败结果。
    // 空参数继续执行 `write_file`/`shell` 是比"报错"危险得多的失败方向；让模型看到具体原因，
    // 下一轮自行重发合法参数。这一步不触发审批/沙箱/资源锁，也不产生任何副作用。
    if (call.parseError !== undefined) {
      const reason = `工具参数解析失败，已拒绝执行：${call.parseError}。请重新发起该工具调用并给出合法 JSON 参数。`;
      log.warn('tool.parse_error', { tool: call.name, callId: call.id });
      this.stage(call.id, {
        kind: 'toolCall',
        run: () =>
          this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
      });
      this.stage(call.id, {
        kind: 'toolResult',
        run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
      });
      return false;
    }
    // SEC-03：不可信来源片段进入写类工具参数 ⇒ enforce 时 fail-closed（shadow 只记录）。
    if (this.blockedByProvenance(call)) return false;
    // 审批 + 沙箱门禁（用户配置策略层）：native 与 JS 路径共用同一道门禁，
    // 保证 --approval / --sandbox 在两种后端下行为一致（修复 #66 旁路缺陷）。
    //
    // 2026-11-07 审计 P0：门禁端口自身抛异常时，旧实现让它穿到 ToolScheduler.safeExecute，
    // 转成失败结果后被调用点丢弃——staged 为空 ⇒ 事件流**既无 tool_call 也无 tool_result**，
    // 模型看到的是自己从未调用过。此处把异常收敛为「带原因的拒绝结果」，与正常拒绝共用
    // 同一条配对补录路径，守住「每步配对」铁律。
    const denied = await this.gateWithPairing(call, context.sessionId);
    if (denied !== undefined) {
      log.warn('tool.denied', { tool: call.name, callId: call.id, error: denied.error });
      // 先记录 toolCall 事件：被拒工具若只留 tool_result（无对应 tool_call），ContextAssembler
      // 会产出 tool_call_id 悬空的 tool 消息，发给模型时触发 HTTP 400。补 toolCall 使配对合法。
      this.stage(call.id, {
        kind: 'toolCall',
        run: () =>
          this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
      });
      this.stage(denied.callId, {
        kind: 'toolResult',
        run: () => this.deps.recorder.toolResult(denied.callId, false, undefined, denied.error),
      });
      return false;
    }
    log.info('tool.call', { tool: call.name, callId: call.id });
    this.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    // 工具级资源域闸（2026-10-28，BLOCKERS §5）：门禁**之后**取锁（等审批绝不持锁）、
    // pre 钩子**之前**——钩子语义是"执行前拦截/审计"，应在互斥窗口内。取锁失败（会话取消）
    // 走与门禁拒绝相同的配对兜底：补 tool_result，绝不留孤儿 tool_call。
    const acquired = await this.acquireResourceDomains(call, context);
    if (typeof acquired === 'boolean') return acquired;
    const hookContext = {
      sessionId: context.sessionId,
      toolName: call.name,
      target: this.targetOf(call),
      args: call.arguments,
    };
    // 结果是否已落事件流：catch 里据此决定「补录失败结果」还是「只是重抛已记录的结果」。
    let recorded = false;
    try {
      // pre 钩子必须先于任何执行路径（native FFI / JS）：pre 的语义是「执行前拦截/审计」，
      // 放到执行之后就退化成事后通知，既拦不住也记不准。
      if (this.deps.hooks !== undefined) {
        await this.deps.hooks.pre(hookContext);
      }
      // FFI 热路径（#66）：pre 之后才真正执行；只接管 supports() 声明的语义等价工具。
      const nativeOutcome = await this.runNativeIfEquivalent(call, context, hookContext);
      if (nativeOutcome !== undefined) {
        return nativeOutcome;
      }
      const result = await this.executeWithRetry(call, context);
      // 先记录真实结果、再跑 post 钩子（2026-10-01 审计，与 native 路径对齐）：
      // 写类/副作用类工具走到这里时**副作用已经落地**（文件已写、命令已跑）；
      // 若 post 钩子抛错走下方 catch，模型会看到「工具执行异常」并以过时假设重试，
      // supervisor 也会收到一条假失败信号推动误降级 —— 类头注释「post 失败不影响已成功
      // 的结果」说的就是这个顺序。
      if (call.name === TOOL_NAMES.rollback && result.ok) {
        // 回滚墓碑（2026-11-03，盘点 BLOCKER 修复）：成功回滚已把事件流截断到快照，
        // 本轮 `assistant(tool_calls)` 前驱随截断消失——此时再落 tool_result 会投影出
        // 悬空 tool 消息，下一轮请求被厂商 400。改落一条自包含的 `rollback` 墓碑事件
        // （sessionRecorder.rollback），投影层把它翻成 user 说明，审计流没有看不见的步骤。
        // 失败路径（无检查点等）没有发生截断，走下方普通配对，模型照常看到失败原因。
        this.recordRollbackTombstone(call, result, context.sessionId);
      } else {
        await this.recordToolResult(call.name, result, context.sessionId);
      }
      // M19-d：毒工具计数——只统计真实执行结果（成功清零 / 失败累加）。
      this.noteToolOutcome(call.name, result.ok, result.error);
      recorded = true;
      await this.runPostHookSafely(hookContext, call, result);
      // U4：写类工具成功执行后主动失效 repo-map 缓存（消除 30s TTL 陈旧窗口）。
      this.maybeInvalidateRepoMap(call, result);
      return result.ok;
    } catch (error) {
      // 取消不是工具失败：不得补录 failed tool_result（那会把「用户停止」伪装成「工具出错」，
      // 且回合会继续下一轮）。直接穿透给 TurnRunner/Agent 走取消收尾。
      if (StepToolExecutor.isCancellation(error)) throw error;
      if (!recorded) {
        // 2026-11-07 审计 P1-23：`recordToolResult` 可能**已暂存 toolResult 之后**才抛错
        // （例如附件外置/监督上报阶段）。此时再补录会落下同 callId 的第二条 tool_result。
        // 以暂存动作为准：已有 toolResult 就不再补，也不重复上报失败。
        const alreadyStaged = (this.staged.get(call.id) ?? []).some(
          (record) => record.kind === 'toolResult',
        );
        if (!alreadyStaged) {
          // 兜底配对：链路异常（pre 钩子抛错 / 工具端口抛错 / 外溢落盘失败等）必须让模型
          // 看到一条失败结果，绝不留孤儿 tool_call（否则下一步请求 HTTP 400）。
          const message = error instanceof Error ? error.message : String(error);
          const text = `工具执行异常: ${message}`;
          log.warn('tool.call.failed', { tool: call.name, callId: call.id, error: message });
          this.stage(call.id, {
            kind: 'toolResult',
            run: () => this.deps.recorder.toolResult(call.id, false, undefined, text),
          });
          if (!SupervisorHealthSignal.isPolicyDenial(text, 'execution-error')) {
            this.deps.supervisor?.report(call.name, 'failure', text);
          }
          // M19-d：兜底配对的链路异常同样计入毒工具连败。
          this.noteToolOutcome(call.name, false, text);
        }
      }
      return false;
    } finally {
      // 资源域锁在一切出口（成功/失败/异常）都必须释放；释放幂等，绝不跨工具泄漏持锁窗口。
      acquired();
    }
  }

  /**
   * 毒工具连败记账（M19-d）：成功清零、失败累加并记最近错误摘要。
   * @param toolName 工具名。
   * @param ok 本结果是否成功。
   * @param errorText 失败原因（自由文本，取前 160 字符作摘要）。
   * @returns 无返回值。
   */
  private noteToolOutcome(toolName: string, ok: boolean, errorText: string | undefined): void {
    if (ok) {
      this.poisonStreak.delete(toolName);
      return;
    }
    const entry = this.poisonStreak.get(toolName) ?? { count: 0, lastError: '' };
    entry.count += 1;
    entry.lastError = (errorText ?? '未知错误').slice(0, 160);
    this.poisonStreak.set(toolName, entry);
  }

  /**
   * 毒工具诊断提示（M19-d）：下一步上下文动态尾段的注入素材。
   * @returns 达到连败阈值的工具提示列表（按工具名排序，输出确定）。
   */
  public poisonToolNotices(): string[] {
    const notices: string[] = [];
    for (const [tool, { count, lastError }] of this.poisonStreak) {
      if (count >= StepToolExecutor.POISON_THRESHOLD) {
        notices.push(
          `【工具异常】${tool} 已连续失败 ${String(count)} 次（最近错误：${lastError}）。` +
            '请先诊断根因：检查参数是否越界/资源是否存在、换用其它工具，或向用户说明障碍——不要原样重试。',
        );
      }
    }
    return notices.sort();
  }

  /**
   * 取工具声明的资源域锁（2026-10-28，BLOCKERS §5）。
   *
   * @param call 工具调用。
   * @param context 工具上下文（会话/取消信号）。
   * @returns 成功 = 幂等释放函数；失败（会话取消）= 已补录配对失败结果并返回 false。
   */
  private async acquireResourceDomains(
    call: ToolCall,
    context: ToolContext,
  ): Promise<(() => void) | false> {
    try {
      return await this.resourceGate.acquire(call.name, context.sessionId, context.signal);
    } catch (error) {
      // 取消（信号已 abort / LockError('aborted')）不是资源域失败：不得补录 tool_result。
      if (StepToolExecutor.isCancellation(error) || context.signal?.aborted === true) {
        throw new CancelledError(
          context.signal !== undefined
            ? CancelledError.reasonOf(context.signal)
            : 'user',
        );
      }
      const reason =
        error instanceof LockError
          ? `资源域等待被取消（${call.name}）：${error.message}`
          : `资源域获取失败（${call.name}）：${error instanceof Error ? error.message : String(error)}`;
      log.warn('tool.resource.acquire_failed', { tool: call.name, callId: call.id, error: reason });
      this.stage(call.id, {
        kind: 'toolResult',
        run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
      });
      return false;
    }
  }

  /**
   * 跑 post 钩子并隔离其异常（两条执行路径共用，调用方 `await` 保证时序不变）。
   *
   * post 钩子抛错时只告警、绝不改写已成功的结果：工具的副作用（文件写 / 命令执行）
   * 在此之前已经落地，把钩子异常谎报成「工具执行异常」会让模型以过时假设重试、
   * 并给监督内核一条假失败信号（2026-10-01 审计）。
   *
   * @param hookContext 钩子上下文（会话 / 工具名 / 目标 / 实参）。
   * @param call 工具调用（日志归因用）。
   * @param result 工具真实结果（原样交给钩子）。
   * @returns 无返回值（钩子异常被吞掉并留 `tool.hook.post.failed` 观测行）。
   */
  private async runPostHookSafely(
    hookContext: {
      sessionId: string;
      toolName: string;
      target: string;
      args: Record<string, unknown>;
    },
    call: ToolCall,
    result: ToolResult,
  ): Promise<void> {
    if (this.deps.hooks === undefined) {
      return;
    }
    try {
      await this.deps.hooks.post(hookContext, result);
    } catch (hookError) {
      const message = hookError instanceof Error ? hookError.message : String(hookError);
      log.warn('tool.hook.post.failed', { tool: call.name, callId: call.id, error: message });
    }
  }

  /**
   * U4：**明确会写工作区文件**的工具成功后主动失效 repo-map 缓存，消除 TTL 陈旧窗口。
   * fail-closed：workspaceRoot 未注入 / 工具未成功 / 非写文件工具 / 失效抛错，均静默跳过，绝不崩主流程。
   *
   * 为什么不用 `MUTATING_TOOLS`（2026-10-25）：后者含 `shell` / `run_code` / 子代理等
   * 「可能写盘但不可预知改了哪些文件」的工具，一次成功就会触发 `contentHashes()` 的
   * **全仓重读 + SHA1**（本机 1.0–2.4 s）。`shell` 在真实回合里频率最高（构建/测试/格式化），
   * 实测 20 次可白烧 24–48 s。现在这类工具交给 `fs.watch` 的脏标记 + TTL 复核；只有
   * `REPO_MAP_INVALIDATING_TOOLS`（write_file/edit/apply_patch/patch_candidates/rollback）立即失效。
   *
   * 仍走**软失效**（`invalidate`）而非硬删：未变则复用同一语料实例，真变才重建。
   *
   * @param call 已执行的工具调用。
   * @param result 该调用的结果（只读 ok）。
   * @returns 无返回值（失败静默）。
   */
  private maybeInvalidateRepoMap(call: ToolCall, result: { ok: boolean }): void {
    if (this.deps.workspaceRoot === undefined) {
      return;
    }
    if (!result.ok) {
      return;
    }
    if (!REPO_MAP_INVALIDATING_TOOLS.has(call.name)) {
      return;
    }
    try {
      this.deps.repoMapContext.invalidate(this.deps.workspaceRoot);
    } catch {
      // 缓存失效失败不影响主流程
    }
  }

  /**
   * 执行工具；只读工具遇到瞬态网络/进程错误时重试一次。
   *
   * 为什么不重试写类：重放 `write_file`/`shell` 可能双写；宁可让模型看到失败并自行决定。
   * 重试保持同一 `call.id`，不产生额外的 tool_call/tool_result 配对。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 工具结果（首次成功即返回）。
   */
  private async executeWithRetry(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const attempts = StepToolExecutor.RETRYABLE_TOOLS.has(call.name) ? 2 : 1;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        // M19-e：看门狗（外层）× 取消竞速（内层）——取消仍即时穿透，挂死工具有墙钟上界。
        return await StepToolExecutor.raceDeadline(
          StepToolExecutor.raceAbort(this.deps.tools.execute(call, context), context.signal),
          this.watchdogMs(),
          call.name,
          call.id,
        );
      } catch (error) {
        if (StepToolExecutor.isCancellation(error)) throw error;
        lastError = error;
        if (attempt >= attempts || !StepToolExecutor.isTransient(error)) {
          throw error;
        }
        log.warn('tool.retry.transient', { tool: call.name, callId: call.id, attempt });
      }
    }
    throw lastError;
  }

  /** 看门狗毫秒（M19-e）：deps 显式配置优先（含 0=关闭），缺省 10 分钟。 */
  private watchdogMs(): number {
    return this.deps.toolCallTimeoutMs ?? StepToolExecutor.DEFAULT_TOOL_CALL_TIMEOUT_MS;
  }

  /**
   * 工具执行与看门狗竞速（M19-e）：deadline 先到即放弃等待。
   *
   * 挂死且无视取消信号的工具此前会**冻结整回合**（LoopGuard 只在步间采样，工具在飞时
   * 永不 tick；shell/web 有自带超时，MCP/浏览器/自定义工具没有）。超时给出可读的失败
   * 错误（不含英文 timeout 词，避免被只读重试误判为瞬态再等一轮）；底层工具仍在后台
   * 运行，其结果被丢弃——Promise.race 对落败方仍挂有处理器，不会成为 unhandled rejection。
   * @param promise 已与取消信号竞速的工具执行 promise。
   * @param timeoutMs 看门狗毫秒（0 = 关闭，原样返回）。
   * @param toolName 工具名（错误消息与日志用）。
   * @param callId 调用 id（日志用）。
   * @returns 工具结果；超时时抛 Error。
   */
  private static raceDeadline<T>(
    promise: Promise<T>,
    timeoutMs: number,
    toolName: string,
    callId: string,
  ): Promise<T> {
    if (timeoutMs <= 0) return promise;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          log.warn('tool.watchdog.deadline', {
            tool: toolName,
            callId,
            timeoutMs,
          });
          reject(
            new Error(
              `工具执行超时（看门狗）：${toolName} 超过 ${String(Math.round(timeoutMs / 1000))}s ` +
                '未返回，已放弃等待；工具可能仍在后台运行。请改用其它方式或向用户说明。',
            ),
          );
        },
        timeoutMs,
      );
    });
    void promise.catch(() => undefined);
    return Promise.race([promise, deadline]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  /**
   * 工具执行与取消信号竞速：先到者胜。
   *
   * 工具处理器是外部代码（可能跑 60s 的 shell/网络），此前执行器只把 signal **下传**、
   * 自己却一直 await 工具完成——用户按停止后要等工具自然结束，回合还会以 `aborted:false`
   * 收尾（2026-11-06 压测复现）。竞速让取消立即穿透；底层工具若忽略 signal 仍会在后台跑完，
   * 但主循环已按取消收尾（工具侧协作取消仍由 signal 驱动）。
   * @param promise 工具执行 promise。
   * @param signal 会话取消信号（可能 undefined）。
   * @returns 工具结果；取消先到时抛 CancelledError。
   */
  private static async raceAbort<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    if (signal === undefined) return promise;
    if (signal.aborted) {
      void promise.catch(() => undefined);
      throw new CancelledError(CancelledError.reasonOf(signal));
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        reject(new CancelledError(CancelledError.reasonOf(signal)));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  /** 是否取消异常（本仓 CancelledError 或同形跨包错误）。 */
  private static isCancellation(error: unknown): boolean {
    return (
      error instanceof CancelledError ||
      (error as { name?: unknown } | null)?.name === 'CancelledError'
    );
  }

  /**
   * 是否瞬态错误（只用于只读工具的单次重试判据）。
   * @param error 捕获的异常。
   * @returns 命中网络/限流类错误码或消息时为 true。
   */
  private static isTransient(error: unknown): boolean {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|timed? ?out|HTTP (?:429|502|503|504)/iu.test(
      message,
    );
  }

  /**
   * 原生执行（仅当后端声明该工具语义等价时）。
   *
   * 2026-10-21：`--native` 默认开，而内核 fs.* 与 JS 工具语义不等价（offset/limit、行号、
   * 64 MiB 上限、.bak、mkdir -p、内容账本）。真实后端的 `supports()` 恒 false；
   * 未实现 `supports()` 的 stub 按「支持」处理，保持既有测试/嵌入方行为。
   * 根对账失败与内部失败都抛回调用方 → 回退 JS（其根恒正确）。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @param hookContext 钩子上下文。
   * @returns 原生已处理时为 `ok`；未接管（不支持/内部失败）时 undefined。
   */
  private async runNativeIfEquivalent(
    call: ToolCall,
    context: ToolContext,
    hookContext: {
      sessionId: string;
      toolName: string;
      target: string;
      args: Record<string, unknown>;
    },
  ): Promise<boolean | undefined> {
    const native = this.deps.native;
    if (native === undefined || call.name === TOOL_NAMES.shell) return undefined;
    // 回滚走会话侧 CheckpointManager（截断语义），native FFI 不接管——被接管的话
    // native 路径会在截断后的日志上落悬空 tool_result（2026-11-03 盘点 BLOCKER 修复）。
    if (call.name === TOOL_NAMES.rollback) return undefined;
    if (native.supports?.(call.name) === false) return undefined;
    let nativeResult: ToolResult | undefined;
    try {
      native.syncWorkspaceRoot?.(context.workspaceRoot);
      nativeResult = native.runTool(call);
    } catch {
      log.debug('tool.native.fallback', { tool: call.name, callId: call.id });
    }
    if (nativeResult === undefined) return undefined;
    await this.recordToolResult(call.name, nativeResult, context.sessionId);
    await this.runPostHookSafely(hookContext, call, nativeResult);
    this.maybeInvalidateRepoMap(call, nativeResult);
    return nativeResult.ok;
  }

  /**
   * 落回滚墓碑事件（成功回滚专用，见 runToolCall 内的调用点）。
   *
   * 监督上报照常（回滚成功不是失败信号）；外溢/注入护栏不适用——墓碑不是模型可见的
   * tool 结果，投影层把 note 翻成 user 说明。
   * @param call 发起回滚的工具调用。
   * @param result 回滚工具的成功结果（note 取其 output，含目标检查点与事件数）。
   * @param sessionId 会话 ID（保留参数与 recordToolResult 对齐，供日志与未来分流）。
   * @returns 无返回值。
   */
  private recordRollbackTombstone(call: ToolCall, result: ToolResult, sessionId: string): void {
    const note = result.output ?? result.error ?? `已回滚（调用 ${call.id}）`;
    this.stage(call.id, {
      kind: 'rollback',
      run: () => this.deps.recorder.rollback(call.id, result.ok, note),
    });
    log.info('tool.rollback.tombstone', { tool: call.name, callId: call.id, sessionId });
    this.deps.supervisor?.report(call.name, result.ok ? 'success' : 'failure', note);
  }

  /**
   * 记录工具结果（#74）：超大输出先外溢为预览 + 定位符，避免撑爆上下文。
   *
   * @param toolName 工具名（外溢与监督上报用）。
   * @param result 原始工具结果。
   * @param sessionId 会话 id（外溢后端定位用）。
   * @returns 记录（含可选外溢 / 注入隔离 / 沙箱拒绝标注 / 监督上报）完成后的 Promise。
   */
  private async recordToolResult(
    toolName: string,
    result: ToolResult,
    sessionId: string,
  ): Promise<void> {
    const spiller = this.deps.spiller;
    // 凭据打码（2026-11-07 审计 P1）：工具输出会整段落盘/进 SSE/进审计包，
    // 必须在**外溢落盘之前**打码，否则 `.env` 一读就同时污染磁盘与事件流。
    const redacted = StepToolExecutor.redactResult(result);
    const stored =
      spiller === undefined ? redacted : await spiller.apply(toolName, redacted, sessionId);
    if (spiller !== undefined) {
      log.debug('tool.spilled', { tool: toolName, ok: result.ok });
    }
    // (D1) 三态生效模式：off 不跑 / shadow 跑但不改行为 / enforce 跑且生效。
    const guardMode = EnforcementModeResolver.modeOf(this.deps.promptInjectionGuard);
    const guarded = EnforcementModeResolver.observes(guardMode)
      ? this.guardInjection(toolName, stored, guardMode)
      : stored;
    const annotated = this.annotateDenial(guarded);
    // 附件内存外置（2026-10-23）：大附件在**记录前**写盘，内存事件只留 `path`；
    // 模型下一次投影时由 `ContextAssembler` 按路径水合，UI 只显示 chip 名称。
    // 外置失败是优化失败而非功能失败：保留原 files，主流程照常。
    let files = result.files;
    const attachmentSpiller = this.deps.attachmentSpiller;
    if (attachmentSpiller !== undefined && files !== undefined && files.length > 0) {
      try {
        files = await attachmentSpiller.spillFiles(sessionId, files);
      } catch (error) {
        log.warn('tool.attachment.spill_failed', {
          tool: toolName,
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.stage(annotated.callId, {
      kind: 'toolResult',
      run: () =>
        this.deps.recorder.toolResult(
          annotated.callId,
          annotated.ok,
          annotated.output,
          annotated.error,
          files,
        ),
    });
    // I-P0-3：工具执行成败上报监督内核（native + JS 全路径共用此处，覆盖完整）。
    // 策略拒绝（审批/沙箱/监督内核）不算工具健康失败：否则一次拒绝会推进 safe，
    // safe 又拒绝后续危险工具，形成自锁（实测长任务 3 小时循环）。
    // 命令「执行完但非零退出」同理不算（2026-10-27 真模型跑测）：一次红测试是日常中间态，
    // 不是工具坏了；判定用**原始结果**的 exitCode（外溢/注入护栏可能重建结果对象）。
    if (annotated.ok) {
      this.deps.supervisor?.report(toolName, 'success');
    } else if (!SupervisorHealthSignal.isPolicyDenial(annotated.error, annotated.errorCode)) {
      if (SupervisorHealthSignal.isCommandOutcome(result)) {
        log.debug('tool.command.nonzero', { tool: toolName, exitCode: result.exitCode });
      } else {
        this.deps.supervisor?.report(toolName, 'failure', annotated.error);
      }
    }
  }

  /**
   * 对工具结果的自由文本做凭据打码（output / error）。
   *
   * @param result 原始工具结果。
   * @returns 打码后的结果；无命中时原对象（引用不变）。
   */
  private static redactResult(result: ToolResult): ToolResult {
    const output =
      result.output === undefined ? undefined : SecretRedactor.redactText(result.output);
    const error = result.error === undefined ? undefined : SecretRedactor.redactText(result.error);
    if (output === result.output && error === result.error) {
      return result;
    }
    return {
      ...result,
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  }

  /**
   * 提示注入护栏：工具结果 output 进模型上下文前做确定性扫描。
   *
   * - `enforce`：命中即隔离（替换为隔离标记，保留「已被拦截」信号，不把疑似注入喂给模型）；
   * - `shadow`：命中**只记不改**——写 `tool.injection.shadow` 告警但原样放行（D1：用于在生产
   *   流量上攒真实误报/漏报，弥补离线快照仅 32 例的度量不足）；
   * - `off`：本方法根本不被调用（见 `recordToolResult`）。
   *
   * P4：按工具名推断**来源信任级**并以之判定——外部抓取（web_search）弱证据即拦，
   * 本机命令输出（shell）需更强证据，以降低日志类误报。未登记工具回落 `unknown`（保守）。
   *
   * **兜底策略（D2）**：扫描器自身异常时**不再一律放行**。`enforce` 档 fail-closed 保守隔离
   * （否则「扫描器坏了」＝「护栏不存在」）；`shadow`/`off` 档原样返回以守住「不改行为」契约。
   * 策略抽成纯函数 `guardFailureResult` 以便单测。
   *
   * @param toolName 工具名（来源推断 + 命中告警用）。
   * @param result 原始（已可选外溢过的）工具结果。
   * @param mode 生效模式（`enforce` 改行为；`shadow` 只记录）。
   * @returns 按模式处理后的结果；扫描器异常时按 `guardFailureResult` 的兜底策略返回。
   */
  private guardInjection(toolName: string, result: ToolResult, mode: EnforcementMode): ToolResult {
    try {
      const guarded = PromptInjectionGuard.guardToolResult(
        result,
        ToolOutputTrust.fromToolName(toolName),
        this.deps.promptInjectionGuardThresholds,
      );
      if (!guarded.blocked) {
        return guarded;
      }
      // (P4 升档) 用「是否强规则命中 + 弱证据策略」解析处置，替代旧版二值 `applies(mode)` 逻辑：
      //  - 非 enforce（off/shadow）：恒 'shadow'——只记不改（D1 观测档契约）；
      //  - enforce + 强规则命中：恒 'block'（高置信，无降级空间）；
      //  - enforce + 弱证据命中：由 weakPolicy 决定（'block' 隔离 / 'observe' 仅记不隔离）。
      const hasStrongHit = guarded.hits.some((hit) => hit.severity === 'strong');
      const disposition = EnforcementModeResolver.resolveInjectionDisposition(
        mode,
        hasStrongHit,
        this.deps.promptInjectionGuardWeakPolicy,
      );
      if (disposition === 'shadow') {
        log.warn('tool.injection.shadow', {
          tool: toolName,
          tier: guarded.tier,
          hits: guarded.hits.length,
        });
        return result;
      }
      if (disposition === 'observe') {
        // 弱证据降级：只记录不隔离（weakPolicy='observe'），牺牲部分弱证据拦截以降误伤。
        log.warn('tool.injection.observe', {
          tool: toolName,
          tier: guarded.tier,
          hits: guarded.hits.length,
        });
        return result;
      }
      log.warn('tool.injection', {
        tool: toolName,
        tier: guarded.tier,
        hits: guarded.hits.length,
      });
      return guarded;
    } catch {
      return PromptInjectionGuard.guardFailureResult(result, mode);
    }
  }

  /**
   * 执行期沙箱拒绝标注（G3）：若结果为失败且错误特征命中 OS 沙箱拒绝签名，
   * 前缀 [沙箱拒绝] 便于模型/可观测层识别"这是沙箱拦截而非一般错误"，进而决定是否提权重试。
   *
   * @param result 工具结果。
   * @returns 命中沙箱拒绝签名时带前缀的新结果；否则原样返回。
   */
  private annotateDenial(result: ToolResult): ToolResult {
    if (result.ok || result.error === undefined) {
      return result;
    }
    if (SandboxDenial.isLikelySandboxDenied({ message: result.error })) {
      return { ...result, error: `[沙箱拒绝] ${result.error}`, errorCode: 'sandbox-denial' };
    }
    return result;
  }

  /**
   * 提取动作目标（用于钩子/记录）。
   *
   * @param call 工具调用。
   * @returns command → path → 工具名 的优先顺序取值。
   */
  private targetOf(call: ToolCall): string {
    return String(call.arguments['command'] ?? call.arguments['path'] ?? call.name);
  }
}
