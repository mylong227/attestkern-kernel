import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { MemoryConsolidator } from './memory/memoryConsolidator.ts';
import { EffectExecutor } from './effects/effectExecutor.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type {
  ModelContextSnapshot,
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelToolSpec,
  ModelUsage,
} from '../../contracts/ports/model/model.ts';
import { ModelFinishReasons } from '../util/modelFinishReasons.ts';
import { ModelCallError } from '../../contracts/errors/modelCallError.ts';
import { ContextBreakdownEstimator } from '../util/contextBreakdownEstimator.ts';
import { TokenEstimator } from '../util/tokenEstimator.ts';
import type { StepContextBuilder } from './stepContextBuilder.ts';
import { TurnTokenBudget, type TurnCallKind } from './turn/turnTokenBudget.ts';
import { TokenBudgetExceededError } from './turn/tokenBudgetExceededError.ts';
import type { StepToolExecutor } from './stepToolExecutor.ts';
import { LegacyStepBindings } from './legacyStepBindings.ts';
import type { StepRunnerDeps } from './stepTypes/stepRunnerDeps.ts';
import type { ModelInvocationDeps } from './stepTypes/modelInvocationDeps.ts';
import type { StepOutcome } from './stepTypes/stepOutcome.ts';
import type { ToolResultBudgetReadout } from '../../contracts/ports/composition/toolResultBudgetReadout.ts';
import type { LoopResultObservation } from './loop/loopGuard.ts';
import { CancelledError } from './loop/cancelledError.ts';
import { StepCancellation } from './loop/stepCancellation.ts';
import { ModelRequestFingerprint } from './modelRequestFingerprint.ts';
import { log } from '../util/logger.ts';
import { TokenCount } from '../util/tokenCount.ts';

/** 单步运行依赖（全部来自端口）。定义已迁至 `stepTypes.ts`，此处再导出以稳定公共 API。 */
export type { StepRunnerDeps } from './stepTypes/stepRunnerDeps.ts';

/** 单步结果类型：产出了文本 / 发起了工具调用 / 空响应。 */
export type { StepOutcome } from './stepTypes/stepOutcome.ts';

/**
 * 单步执行器：一次模型请求 + 经 审批→沙箱→执行 链路的工具调用。
 *
 * P6.3 职责缝拆分后，本类**只负责编排**，两个协作者各承担一件事：
 *  - 上下文组装（常驻指令 / repo-map / 压缩游标）→ {@link StepContextBuilder}
 *  - 工具调用链路（门禁 → pre → 执行 → post → 记录）→ {@link StepToolExecutor}
 *
 * 生产装配传入模型依赖和已经绑定的协作者。旧 /runtime 调用方仍可传入单个参数。
 */
export class StepRunner {
  /** 通过当前回合的沙箱与事件记录器执行空闲固化。 */
  public async consolidateMemory(extractor: import('../../contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts').MemoryExtractorPort): Promise<void> {
    const consolidator = new MemoryConsolidator(extractor, {
      effects: new EffectExecutor({ sandbox: this.deps.sandbox }),
      onEvent: (record) => this.deps.recorder.audit({ effect: record }),
    });
    await consolidator.runOnce(this.deps.recorder.sessionId(), this.deps.recorder.allEvents(), this.deps.signal);
  }
  private contextMs: number = 0;
  private readonly tokenBudget: TurnTokenBudget;
  private auxiliaryCalls: Promise<void> = Promise.resolve();
  /** 回合内端点上报的 token 累计；账本在 {@link TurnTokenBudget}，这里只读（与预算扣减同源）。 */
  public get measuredTokensOfTurn(): number { return this.tokenBudget.measuredTokens; }
  public get nearSoftTokenBudget(): boolean { return this.tokenBudget.nearSoftLimit; }
  public enterBudgetWrapUp(): void { this.tokenBudget.enterWrapUp(); }
  /** 上下文容量分解器：在发请求的同一位置对「实际送出的消息 + 工具」取实测快照。 */
  private readonly breakdown: ContextBreakdownEstimator;
  /** 本步模型发出的工具调用（V2 失控检测观测用；text/empty 步为空数组）。 */
  private lastToolCalls: readonly ToolCall[] = [];
  /** 本步工具结果（LoopGuard 的 `redundant-result` 检测用；无工具步为空数组）。 */
  private lastToolResults: readonly LoopResultObservation[] = [];
  /** 本步模型用量（V2.1 token 预算终止用；模型未上报时为 undefined）。 */
  private lastUsage: ModelUsage | undefined;
  /** 本步实际送出上下文的占用快照（随 model 事件落日志，UI 容量面板读实测值）。 */
  private lastContext: ModelContextSnapshot | undefined;
  /**
   * 本步**最后一次实际请求**的 prompt 稳定哈希（R10/D1，见 {@link ModelRequestFingerprint}）。
   *
   * 口径：只认本步第一个请求——续写 / 溢出压缩重试 / 过载降级都会从派生上下文再发请求，
   * 若让它们覆盖，回滚判据就会拿「一条派生请求」去比历史，等价性失去意义（`invoke` 用
   * `??=` 保证首请求口径，`requestModel` 每步开头清空）。
   * 落点：随本步 `model` 事件 payload 的 `requestHash` 成为可观测事实。
   */
  private lastRequestHash: string | undefined;
  /**
   * 请求指纹实例（阶段 2 步骤 3）：优先复用会话级的 `deps.sessionState.requestFingerprint`
   * （跨回合共享前缀缓存、会话间隔离）；直接构造的测试装配无 sessionState 时自建一份，
   * 行为等价单回合（与 `sessionState` 的既有 fallback 口径一致）。
   */
  private readonly requestFingerprint: ModelRequestFingerprint;
  /**
   * 本步主请求实际送出的工具数组（M88：兜底摘要沿用同一数组）。
   *
   * provider 的序列化 prompt 中 **tools 位于 system 与全部消息之前**——tools 变一个字节，
   * 可复用前缀就从 0 算起。`finalize` 兜底请求是整个会话最大的 prompt（全部历史 + 交接指令），
   * 若在这里传 `tools: []`，tools+system+历史全段按全价重算。沿用主请求的同一数组
   * （同字节 ⇒ 前缀逐字节连续），模型仍试图调工具时按原口径回退一次（见 `finalize`）。
   */
  private lastRequestTools: readonly ToolDefinition[] | undefined;
  /** 上一条请求完成时刻（M88 gapMs 分因面：本步请求发起时据此算间隔）。 */
  private lastRequestCompletedAtMs: number | undefined;
  /** 本步请求发起时距上一条请求完成的间隔（首条请求为 undefined；随读数落分因面）。 */
  private lastStepGapMs: number | undefined;
  /** 本实例累计完成的模型请求数（M88 逐步入账的捕获闸门：预算熔断等半途路径不误捕获旧读数）。 */
  private completedRequestCount = 0;

  /** 本步模型用量（TurnRunner 预算累计读；无 usage 的模型恒 undefined）。 */
  public get usageOfLastStep(): ModelUsage | undefined {
    return this.lastUsage;
  }

  /** 本步上下文占用快照（诊断/单测用；本步未发请求时为 undefined）。 */
  public get contextOfLastStep(): ModelContextSnapshot | undefined {
    return this.lastContext;
  }

  /** 最近一步的工具调用（LoopGuard 观测入口；无工具步为空数组）。 */
  public get toolCallsOfLastStep(): readonly ToolCall[] {
    return this.lastToolCalls;
  }

  /** 最近一步的工具结果（LoopGuard 冗余取回检测；无工具步为空数组）。 */
  public get toolResultsOfLastStep(): readonly LoopResultObservation[] {
    return this.lastToolResults;
  }

  /**
   * 本步请求发起时距上一条请求完成的间隔（M88 gapMs 分因面；首条请求为 undefined）。
   * 读数（`ContextCacheReadout.gapMs`）与 `CacheHitRateWatch` 的 TTL 归因读它。
   */
  public get gapOfLastStep(): number | undefined {
    return this.lastStepGapMs;
  }

  /**
   * 本实例累计完成的模型请求数（M88 逐步入账的捕获闸门）：主请求完成 +1（续写/恢复算一次），
   * 兜底摘要完成 +1。`TurnRunner` 据此判断「本步是否真的发过请求」——预算熔断等半途
   * 返回不能拿上一步的读数重复入账。
   */
  public get completedRequests(): number {
    return this.completedRequestCount;
  }

  /**
   * 本回合工具结果预算读数（M94）：计量器随本 Runner 逐回合新建（`AgentStepAssembler`），
   * spill（管线）与 trim/snip（shapers）在回合执行途中累入，`Agent` 收尾（成功与失败路径
   * 都要）经 `AgentTurnFinalizer.recordBudgetReadout` 冲账一次。
   * @returns 读数；本回合零事件为 undefined（absent ≠ 0，单消费者纪律——不要读两次）。
   */
  public get budgetReadoutOfTurn(): ToolResultBudgetReadout | undefined {
    return this.deps.budgetMeter?.readout();
  }

  /**
   * 从事件日志尾部取回本步工具结果（只读、不复制正文之外的结构）。
   *
   * 为什么不改 `StepToolExecutor.run` 的返回值：工具结果在**执行时**已由执行器记录，
   * 这里只做一次「按 callId 对齐」的尾部扫描——不侵入审批/沙箱/钩子那条链路，
   * 也不改变执行器「记录即配对」的既有不变量。**M120 有界化**：不再全量建
   * {@link ToolCallPairs} 索引（8k 事件实测 ≈3ms/步、随回合长度线性劣化），改为
   * 事件流**逆序直扫**、命中本步 callId 即收、收满 `calls.length` 条即停——
   * 结果语义逐位一致（原实现的 `results()` 保留全部结果事件、逆序取每 callId 首条；
   * ok/output 归一口径照 `ToolResultEntry` 镜像）。
   *
   * 2026-11-08 审计 P2 的配对收敛在其余三处消费点保持；本方法保留自己的语义——
   * **整段历史**、按事件**逆序**取、只认本步 callId、首条命中即止；
   * 名字来自本步调用表（不是事件里的名字），缺省 `'?'`。
   *
   * @param calls 本步的模型工具调用。
   * @returns 按 callId 去重后的结果观测（顺序为事件顺序的逆序，语义上无所谓）。
   */
  private collectToolResults(calls: readonly ToolCall[]): LoopResultObservation[] {
    const names = new Map(calls.map((call) => [call.id, call.name]));
    const events = this.deps.recorder.allEvents();
    const seen = new Set<string>();
    const results: LoopResultObservation[] = [];
    for (let i = events.length - 1; i >= 0 && results.length < calls.length; i -= 1) {
      const event = events[i];
      if (event === undefined || event.type !== 'tool_result') continue;
      const payload = event.payload as { callId?: unknown; ok?: unknown; output?: unknown } | undefined;
      const callId = typeof payload?.callId === 'string' ? payload.callId : undefined;
      if (callId === undefined || !names.has(callId) || seen.has(callId)) continue;
      seen.add(callId);
      results.push({
        name: names.get(callId)!,
        ok: payload?.ok === true,
        output: typeof payload?.output === 'string' ? payload.output : '',
      });
    }
    return results;
  }

  private readonly deps: ModelInvocationDeps;
  private readonly contextBuilder: StepContextBuilder;
  private readonly toolExecutor: StepToolExecutor;

  /** @internal 生产装配只交付模型调用参数与两个已绑定的协作者。 */
  public constructor(deps: ModelInvocationDeps, context: StepContextBuilder, tools: StepToolExecutor);
  /** 旧 /runtime 单参数入口。仅在构造时投影一次，不保留旧输入。 */
  public constructor(input: StepRunnerDeps);
  public constructor(...args: [StepRunnerDeps] | [ModelInvocationDeps, StepContextBuilder, StepToolExecutor]) {
    const [deps, context, tools] = args.length === 1 ? LegacyStepBindings.bind(args[0]) : args;
    this.deps = deps;
    this.contextBuilder = context;
    this.toolExecutor = tools;
    this.requestFingerprint = deps.sessionState?.requestFingerprint ?? new ModelRequestFingerprint();
    // 与压缩器共享同一 TokenEstimator：容量分解器、压缩路径与回合预算的三套并行缓存栈合一
    // （M8-P2，见 ContextCompactor.estimatorOf 说明）；无压缩器的退路保持原行为（同样三者共用）。
    const estimator = deps.compactor?.estimatorOf() ?? new TokenEstimator();
    this.breakdown = new ContextBreakdownEstimator(estimator);
    this.tokenBudget = new TurnTokenBudget(estimator);
  }

  public configureBudget(limit: number, soft: number): void { this.tokenBudget.configure(limit, soft); }

  /** Serialize auxiliary calls so parallel tools cannot reserve the same remaining turn budget. */
  public invokeAuxiliaryModel(model: ModelPort, request: ModelRequest): Promise<ModelOutput> {
    const pending = this.auxiliaryCalls.then(() => this.invoke(model, request.messages, request.tools, 'auxiliary', request));
    this.auxiliaryCalls = pending.then(() => undefined, () => undefined);
    return pending;
  }

  public resetStream(attempt: number): void { this.deps.live?.onStreamReset?.(this.deps.sessionId, attempt); }

  /**
   * 运行一步。
   *
   * @param context 工具上下文（含 sessionId）。
   * @returns 本步产出：'tool'（发起了工具调用）/'text'（产出文本）/'empty'（空响应）。
   */
  public async run(context: ToolContext): Promise<StepOutcome> {
    const scheduled = AgentResumeGate.takeCalls(context.sessionId);
    const output = scheduled.length > 0 ? { toolCalls: scheduled } : await this.requestModel();
    this.recordReasoning(output.thinking?.text ?? output.reasoning);
    // 模型用量落事件流；无 usage 静默跳过，绝不臆造。`lastUsage` 必须**无条件覆盖**：
    // 某步没有 usage 时保留上一步的值会让 TurnRunner 重复计入预算（提前熔断/多计费）。
    this.lastUsage = output.usage;
    if (output.toolCalls !== undefined && output.toolCalls.length > 0) {
      // 同一 step 的文本不能丢：先记 assistant 文本，再执行工具（事件序 text→tool）。
      if (output.text !== undefined && output.text !== '') {
        this.deps.recorder.assistant(output.text, output.thinking?.text ?? output.reasoning, output.thinking?.signature ?? output.reasoningSignature);
      }
      this.lastToolCalls = output.toolCalls.map((c) => ({
        id: c.id,
        name: c.name,
        arguments: c.arguments,
      }));
      await this.toolExecutor.run(output.toolCalls, {
        ...context,
        invokeModel: (model, request) => this.invokeAuxiliaryModel(model, request),
        onDerivedUsage: (tokens) => this.tokenBudget.recordDerived(tokens),
      });
      this.lastToolResults = this.collectToolResults(this.lastToolCalls);
      return 'tool';
    }
    this.lastToolCalls = [];
    this.lastToolResults = [];
    if (output.text !== undefined) {
      // 推理内容随 assistant 事件同落（不依赖独立 reasoning 事件时序，避免下轮 400）。
      this.deps.recorder.assistant(output.text, output.thinking?.text ?? output.reasoning, output.thinking?.signature ?? output.reasoningSignature);
      return 'text';
    }
    return 'empty';
  }

  /**
   * 步数耗尽兜底（#OBS-9）：做一次无工具模型调用，强制产出最终答复；异常吞掉返回 undefined。
   */

  public async finalize(): Promise<string | undefined> {
    try {
      // 兜底请求同样带着 tools schema 发出：压缩判据必须把这份固定开销算进去，
      // 否则消息已贴近阈值、再叠加数万 token 的 schema 会直接越过真实窗口（400）。
      const tools = this.lastRequestTools ?? [];
      const base = await this.contextBuilder.buildMessages({ tools });
      const messages: ModelMessage[] = [
        ...base,
        {
          role: 'user',
          content: HarnessTexts.runtime('finalizeHandoffPrompt'),
        },
      ];
      // 取消信号透传：`finalize` 是「跑满 maxSteps」时的必然路径，恰恰是已经烧完一整轮 token、
      // 用户最想中断的时刻。原先这里拿不到 signal，也无法经 `RequestStallGuard` 转发外部信号
      // （2026-10-01 审计），于是「停止」按钮在收尾阶段形同虚设。
      // M88 前缀缓存：tools 沿用本步主请求的同一数组（同字节 ⇒ provider 可复用
      // tools+system+全部历史的缓存前缀；`tools: []` 会让整个会话按全价重算）。
      // 交接指令已明示「不要再调用工具」；模型仍试图调工具时按原口径（无工具）回退一次。
      // 兜底摘要同样是发给模型的请求，但它**不是本步的主请求**：把它的哈希写进同名
      // `requestHash` 会让消费方无法区分「本步请求」与「兜底摘要请求」（R10 review P1）。
      // 因此这里不留 `requestHash`；`requestHash` 的语义固定为「本步首个主请求」。
      log.info('step.finalize', { messageCount: messages.length });
      // M92 二轮 P2-1：兜底请求同样进读数 Σ——完成后写 lastContext/lastUsage（两段式两段用量合并），
      // `TurnRunner` 的捕获闸门按 `completedRequests` 推进补捕获（跑满步数/空转止损/失控熔断的回合不再偏样）。
      this.beginRequestGap();
      let output = await this.invoke(this.deps.model, messages, tools, 'finalizing');
      let usageTotal = output.usage;
      // 两段式回退（M88）：模型无视交接指令仍发起工具调用且无文本时，按原兜底语义
      // （`tools: []`，模型无法再调工具、只能输出文本）重试一次；两次用量都如实入账。
      if (
        (output.text === undefined || output.text.trim() === '') &&
        output.toolCalls !== undefined &&
        output.toolCalls.length > 0
      ) {
        // P3-5：第一段的违规工具调用留痕（此前静默丢弃，排障看不到「模型曾试图调工具」）。
        log.warn('step.finalize.tool_call_fallback', {
          toolCalls: output.toolCalls.length,
          names: output.toolCalls.map((call) => call.name).join(','),
        });
        output = await this.invoke(this.deps.model, messages, [], 'finalizing');
        usageTotal = TokenCount.mergeUsage(usageTotal, output.usage);
      }
      const text = output.text;
      this.completeRequest();
      // M92 二轮 P2-1：兜底读数入账的数据面——lastContext/lastUsage 此前只有主请求写。
      this.lastUsage = usageTotal;
      if (text === undefined || text.trim() === '') return undefined;
      this.deps.recorder.assistant(text, output.thinking?.text ?? output.reasoning, output.thinking?.signature ?? output.reasoningSignature);
      return text;
    } catch (error) {
      // 2026-11-11 审计 P2：取消发生在兜底摘要阶段时必须**上抛**——否则丢掉了取消语义，
      // 回合以「正常但被截断」结束（调用方/UI 会把「用户按了 Stop」当成「跑完了」）。
      // 与 ToolScheduler/runToolCall 同一条策略：取消永远向上传播，其余异常才吞并留痕。
      if (CancelledError.is(error)) {
        throw error;
      }
      // 兜底收尾失败必须**留痕**：吞掉异常后本回合会以「没有任何输出」结束，用户与事后排障都
      // 看不到原因（本文件其他失败路径均有日志，唯独这里没有）。
      log.warn('step.finalize.failed', {
        error: ErrorMessage.of(error),
      });
      return undefined;
    }
  }

  /**
   * 请求模型（上下文从事件日志投影，超预算先压缩）。
   * #B3：若 live 端口非空且模型支持 stream，走流式并在 onToolInput 回调里把工具参数增量
   * 转发给 live 端口供 UI 实时渲染；否则退回原 generate 路径（行为逐字节一致，fail-closed）。
   *
   * @returns 模型输出（推理 / 文本 / 工具调用 / 用量）。
   */
  private async requestModel(): Promise<ModelOutput> {
    const contextStarted = performance.now();
    // R10/D1：本步的 prompt 指纹从「本步首个请求」重新取（派生请求不覆盖，见 `lastRequestHash`）。
    this.lastRequestHash = undefined;
    // 先算工具集再组装消息：`buildMessages` 要拿它当**每请求固定开销**（工具 schema 与
    // 消息共用同一 token 预算），否则压缩判据看不到 schema 占用，长会话会越过真实窗口才压缩。
    // 两件事互不依赖（工具集只读注册表/发现寄存器，不读事件），调序无行为差异。
    const tools = this.contextBuilder.effectiveTools();
    // M88：记下本步主请求的工具数组，`finalize` 兜底沿用同一数组（保住 provider 前缀缓存）。
    this.lastRequestTools = tools;
    // M19-d：毒工具诊断提示（此前步骤的连败信号）注入下一步上下文动态尾段。
    let messages = await this.contextBuilder.buildMessages(
      { tools },
      false,
      this.toolExecutor.poisonToolNotices(),
    );
    this.contextMs = performance.now() - contextStarted;
    this.beginRequestGap();
    let output = await this.invokeWithRecovery(messages, tools);
    // CTX-02（2026-10-21）：首次请求的 usage 与 `lastContext` 同源，喂给校准器。
    // 续写/回退后的多次调用**不重复喂**（merged usage 的 promptTokens 会累加，
    // 与单次估算不同源，喂进去会系统性抬高 factor）。
    if ((output.attempts ?? 1) === 1) this.observeCalibration(output.usage);
    let text = output.text;
    let reasoning = output.thinking?.text ?? output.reasoning;
    let usage = output.usage;
    let finishReason = ModelFinishReasons.normalize(output.finishReason);
    const maxRecoveries = Math.max(0, this.deps.maxOutputRecoveries ?? 3);
    let recoveries = 0;
    // LR-02：输出被截断（`length` / `max_tokens` 等厂商字面量）时续写，而不是把半截当完成。
    // 半截 tool_calls 不执行；恢复层只认归一化后的统一值，适配器已在边界完成归一化，
    // 这里再用 `isTruncated` 兜底第三方适配器（2026-10-21）。
    while (ModelFinishReasons.isTruncated(finishReason) && recoveries < maxRecoveries) {
      const partial = text ?? '';
      if (partial.trim() === '' && output.toolCalls === undefined) {
        break;
      }
      recoveries += 1;
      log.warn('model.output.truncated', { recoveries, maxRecoveries });
      this.deps.recorder.system(
        HarnessTexts.runtime('outputTruncatedNotice', {
          recoveries: String(recoveries),
          max: String(maxRecoveries),
        }),
      );
      const continuation: ModelMessage[] = [
        ...messages,
        { role: 'assistant', content: partial,
          reasoningContent: output.thinking?.text ?? output.reasoning, reasoningSignature: output.thinking?.signature ?? output.reasoningSignature },
        {
          role: 'user',
          content: HarnessTexts.runtime('continuationPrompt'),
        },
      ];
      messages = continuation;
      const next = await this.invokeWithRecovery(messages, tools);
      text = StepRunner.joinText(text, next.text);
      reasoning = StepRunner.joinReasoning(reasoning, next.reasoning);
      usage = TokenCount.mergeUsage(usage, next.usage);
      finishReason = ModelFinishReasons.normalize(next.finishReason);
      output = next;
    }
    if (ModelFinishReasons.isTruncated(finishReason)) {
      // 续写次数用尽仍截断：如实保留 finishReason，但**绝不执行半截工具调用**（参数可能不完整）。
      log.warn('model.output.truncated_exhausted', { recoveries, maxRecoveries });
      this.deps.recorder.system(HarnessTexts.runtime('outputTruncatedExhausted'));
      output = { ...output, toolCalls: undefined };
    }
    this.completeRequest();
    return {
      ...output,
      ...(text !== undefined ? { text } : {}),
      ...(reasoning !== undefined && reasoning !== '' ? { reasoning } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
    };
  }

  /**
   * 带恢复的模型调用（LR-03 / LR-04）：
   *  - 400 `prompt_too_long` ⇒ 强制压缩一轮后重试（只重试一次，避免死循环）；
   *  - 529/503 过载 ⇒ 若配置了备用模型，切到备用模型重试一次；
   *  - 其它错误原样上抛（fail-closed）。
   *
   * @param messages 本次请求消息。
   * @param tools 本次可见工具。
   * @returns 模型输出。
   */
  private async invokeWithRecovery(
    messages: readonly ModelMessage[],
    tools: readonly ToolDefinition[],
  ): Promise<ModelOutput> {
    try {
      return await this.invoke(this.deps.model, messages, tools);
    } catch (error) {
      const budgetBlocked = error instanceof TokenBudgetExceededError;
      if (StepRunner.isPromptTooLong(error) && this.deps.compactor !== undefined) {
        log.warn('model.context_overflow.recovering', { messageCount: messages.length });
        this.deps.recorder.system(HarnessTexts.runtime('contextOverflowNotice'));
        const forced = await this.contextBuilder.buildMessages({ tools }, true);
        return await this.invoke(this.deps.model, forced, tools);
      }
      // 回合预算耗尽（2026-12-11 CR P1-3）：仍允许「压缩一次再试」，但这次压缩的成因是**本回合
      // 额度**（下一回合重置），不是上下文窗口超长 ⇒ 必须走**一次性**压缩，绝不写回压缩游标，
      // 否则历史会被永久折叠。额度余量不足（<=0）时压缩毫无收益，直接按预算失败上抛。
      if (budgetBlocked && this.deps.compactor !== undefined) {
        const maxTokens = this.tokenBudget.contextLimit(this.deps.maxOutputTokens);
        if (maxTokens === undefined || maxTokens <= 0) throw error;
        log.warn('model.budget_exhausted.recovering', { messageCount: messages.length, maxTokens });
        const forced = await this.contextBuilder.buildEphemeralMessages({ tools, maxTokens });
        return await this.invoke(this.deps.model, forced, tools);
      }
      if (StepRunner.isOverload(error) && this.deps.fallbackModel !== undefined) {
        log.warn('model.overload.fallback', { fallback: this.deps.fallbackModel.name });
        this.deps.recorder.system(
          HarnessTexts.runtime('modelOverloadNotice', { fallback: this.deps.fallbackModel.name }),
        );
        return await this.invoke(this.deps.fallbackModel, messages, tools);
      }
      throw error;
    }
  }

  /**
   * 单次模型调用（流式/非流式二选一）。
   * @param model 本次使用的模型端口（可能是 fallback）。
   * @param messages 请求消息。
   * @param tools 可见工具。
   * @param kind 调用用途（见 {@link TurnCallKind}）。
   * @param auxiliary 辅助调用自带的请求（仅 `kind === 'auxiliary'` 时给出）。
   * @returns 模型输出。
   */
  private async invoke(
    model: ModelPort,
    messages: readonly ModelMessage[],
    tools: readonly ModelToolSpec[],
    kind: TurnCallKind = 'step',
    auxiliary?: ModelRequest,
  ): Promise<ModelOutput> {
    log.debug('model.request', {
      messageCount: messages.length,
      toolCount: tools.length,
      model: model.name,
    });
    const request = auxiliary === undefined ? {
      messages,
      tools,
      reasoningEffort: this.deps.reasoningEffort,
      // 单次输出上限：未配置时为 undefined（适配器不发 max_tokens，保持端点默认）。
      maxOutputTokens: this.deps.maxOutputTokens,
      // V2：取消信号透传（未注入为 undefined，适配器行为不变）。
      signal: this.deps.signal,
      role: 'executor' as const,
    } : { ...auxiliary, signal: auxiliary.signal ?? this.deps.signal };
    StepCancellation.throwIfCancelled(request.signal);
    request.maxOutputTokens = this.tokenBudget.outputLimit(request, kind);
    // R10/D1：记录本步**最后一次实际请求**的 prompt 指纹（覆盖写：压缩重试/降级后
    // 模型真正看到的是最后一条请求；首次尝试的指纹不是最终事实）。
    if (kind === 'step') this.lastRequestHash = this.requestFingerprint.of(request);
    const snapshot = this.snapshotOf(messages, tools, kind === 'auxiliary');
    if (kind !== 'auxiliary') this.lastContext = snapshot;
    const startedAtMs = Date.now();
    const started = performance.now();
    let firstChunkMs: number | undefined;
    let attempts = 1;
    let result: ModelOutput | undefined;
    let failedUsage: ModelUsage | undefined;
    const stream = model.stream;
    try {
      if (kind !== 'auxiliary' && (this.deps.live !== undefined || kind === 'finalizing') && stream !== undefined) {
        result = await stream.call(model, request, {
          // V2.1：文本增量转发给 live sink（--stream-text 时打到 stdout）；无消费方即丢弃，行为不变。
          onText: (text) => {
            if (text !== '' && firstChunkMs === undefined) firstChunkMs = performance.now() - started;
            if (kind === 'step') this.deps.live?.onTextDelta?.(text, this.deps.sessionId);
          },
          onToolInput: (delta) => { if (kind === 'step') this.deps.live?.onToolInput({ ...delta, sessionId: this.deps.sessionId }); },
          onReset: (attempt) => {
            attempts = attempt;
            if (kind === 'step') this.deps.live?.onStreamReset?.(this.deps.sessionId, attempt);
          },
        });
      } else result = await model.generate(request);
      this.tokenBudget.record(request, result, kind);
      StepCancellation.throwIfCancelled(request.signal);
      return result;
    } catch (error) {
      if (error instanceof ModelCallError && error.usage !== undefined) {
        failedUsage = error.usage;
        this.tokenBudget.record(request, { usage: failedUsage, attempts: error.attempts ?? 1 }, kind);
      }
      if (error instanceof ModelCallError) attempts = error.attempts ?? attempts;
      // AbortSignal.throwIfAborted() 直接抛出 reason。仅转换该原值，保留适配器的结构化错误与用量。
      if (request.signal?.aborted && error === request.signal.reason) StepCancellation.throwIfCancelled(request.signal);
      throw error;
    } finally {
      this.deps.recorder.usage(result?.usage ?? failedUsage, model.name, snapshot,
        kind === 'step' ? this.lastRequestHash : undefined, {
          startedAtMs, durationMs: performance.now() - started, contextMs: this.contextMs,
          ...(firstChunkMs !== undefined ? { firstChunkMs } : {}),
          attempts: result?.attempts ?? attempts, outcome: result === undefined ? 'error' : 'success',
        });
    }
  }

  /** M88 gapMs 分因面：记下本请求发起时距上一条请求完成的间隔（首条请求无基准 ⇒ undefined，与「0 间隔」分开）。 */
  private beginRequestGap(): void {
    this.lastStepGapMs = this.lastRequestCompletedAtMs === undefined ? undefined : Date.now() - this.lastRequestCompletedAtMs;
  }

  /** 主请求（含续写/恢复）完成：推进完成数并记下下一间隔的基准；失败路径不调用——间隔从上一条**完成**的请求起算。 */
  private completeRequest(): void {
    this.lastRequestCompletedAtMs = Date.now();
    this.completedRequestCount += 1;
  }

  /**
   * 是否为 prompt-too-long 类 400（LR-03）。
   * @param error 抛出的错误。
   * @returns 命中时为 true。
   */
  private static isPromptTooLong(error: unknown): boolean {
    if (!(error instanceof ModelCallError) || error.status !== 400) return false;
    const text = `${error.message}\n${error.responseBody ?? ''}`;
    return /prompt.{0,12}too.{0,12}long|context.{0,12}(length|window).{0,12}(exceed|too|max)|maximum context|too many tokens|input.{0,12}too.{0,12}long/i.test(
      text,
    );
  }

  /**
   * 是否为过载类错误（LR-04）。
   * @param error 抛出的错误。
   * @returns 命中时为 true。
   */
  private static isOverload(error: unknown): boolean {
    return error instanceof ModelCallError && (error.status === 529 || error.status === 503);
  }

  /**
   * 合并两段文本（任一段为空时保留另一段）。
   * @param a 第一段。
   * @param b 第二段。
   * @returns 合并文本。
   */
  private static joinText(a: string | undefined, b: string | undefined): string | undefined {
    if (a === undefined || a === '') return b;
    if (b === undefined || b === '') return a;
    return `${a}${b}`;
  }

  /**
   * 合并两段推理文本（换行分隔，避免粘成一个词）。
   * @param a 第一段。
   * @param b 第二段。
   * @returns 合并推理文本。
   */
  private static joinReasoning(a: string | undefined, b: string | undefined): string | undefined {
    if (a === undefined || a === '') return b;
    if (b === undefined || b === '') return a;
    return `${a}\n${b}`;
  }

  /**
   * 把「本地估算 vs 端点实际 promptTokens」喂给校准器（CTX-02，2026-10-21）。
   *
   * 只记录、不改本步行为；压缩器读同一实例的 factor 修正自动窗口阈值。
   * @param usage 本步模型用量（无 usage 时跳过）。
   * @returns 无返回值。
   */
  private observeCalibration(usage: ModelUsage | undefined): void {
    const calibrator = this.deps.calibrator;
    const estimated = this.lastContext?.usedTokens;
    if (
      calibrator === undefined ||
      usage === undefined ||
      estimated === undefined ||
      estimated <= 0 ||
      usage.promptTokens <= 0
    ) {
      return;
    }
    calibrator.observe({ estimated, actual: usage.promptTokens });
    const report = calibrator.report();
    log.debug('context.token_calibration', {
      samples: report.samples,
      medianErrorPct: Number(report.medianErrorPct.toFixed(2)),
      p90ErrorPct: Number(report.p90ErrorPct.toFixed(2)),
      factor: Number(report.factor.toFixed(4)),
    });
  }

  /**
   * 取本步实际送出上下文的快照（估算 token / 工具计数 / 前缀复用率）。
   * @param messages 本轮消息。
   * @param tools 本轮可见工具。
   * @returns 上下文快照。
   */
  private snapshotOf(
    messages: readonly ModelMessage[],
    tools: readonly ModelToolSpec[],
    auxiliary = false,
  ): ModelContextSnapshot {
    const breakdown = this.breakdown.estimate({
      messages,
      tools,
      baseFragmentCount: auxiliary ? 0 : this.deps.fragments?.length ?? 0,
      windowTokens: this.deps.contextWindowTokens ?? 0,
    });
    const snapshot = this.breakdown.snapshotOf(breakdown);
    if (auxiliary) return snapshot;
    // 前缀复用率随快照一起落日志：它是"缓存为什么没命中"在**本机可控面**上的唯一信号
    // （容量面板的分因读它）。首次请求没有基准 ⇒ 字段缺省，读取侧必须把"未知"与"0"分开。
    const reuse = this.contextBuilder.prefixReuseRatioOfLastBuild;
    const toolsReuse = this.contextBuilder.toolsPrefixReuseRatioOfLastBuild;
    if (reuse !== undefined && toolsReuse !== undefined) {
      return { ...snapshot, prefixReuseRatio: reuse, toolsPrefixReuseRatio: toolsReuse };
    }
    if (reuse !== undefined) return { ...snapshot, prefixReuseRatio: reuse };
    // 消息复用率与 tools 复用率同源于一次请求测量：只有 tools 有基准而消息无基准的组合
    // 在测量器里不存在（measure 同时更新两者），故无需单独分支。
    return snapshot;
  }

  /** 记录推理轨迹（空串静默跳过）。 */
  private recordReasoning(reasoning: string | undefined): void {
    if (reasoning !== undefined && reasoning !== '') {
      this.deps.recorder.reasoning(reasoning);
    }
  }
  /**
   * 回滚后重新对齐压缩游标（透传给 {@link StepContextBuilder.rewindCompactionState}）。
   * @returns 无返回值。
   */
  public rewindCompactionState(): void {
    this.contextBuilder.rewindCompactionState();
  }
}
