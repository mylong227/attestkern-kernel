import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool/toolDefinition.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import { TaskQueryDeriver } from '../../foundation/taskQueryDeriver.ts';
import type { CompactionState } from '../../contracts/ports/context/compactionState.ts';
import type { RequestOverhead } from '../../contracts/ports/context/contextCompactor/requestOverhead.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import {
  SessionScopedState, RetrievalSupplyFormat, ToolExposurePlanner, type ContextProjectionDeps, type StepContextPort,
} from '../core/api/projection.ts';
import { CompactionStateCodec } from './compaction/compactionStateCodec.ts';
import { TaskRequestProjection } from './compaction/taskRequestProjection.ts';
import { TokenEstimator } from '../../foundation/tokenEstimator.ts';
import { ContextAssembler } from './contextAssembler.ts';
import { ContextShapers } from './contextShapers.ts';
import { toolExposureLexicon } from './toolExposureLexicon/toolExposureLexicon.ts';
import { RuntimeFlags } from '../core/api/policy.ts';
import { log } from '../util/api/logging.ts';
import { ArrayAt } from '../../foundation/arrayAt.ts';

const defaultExposurePlanner = new ToolExposurePlanner(toolExposureLexicon);

/**
 * 单步「上下文组装」协作者（从 `StepRunner` 按职责缝抽出，P6.3 上帝类收口）。
 *
 * 职责单一：把事件日志投影成发给模型的消息列表，并把本轮可见工具集算出来。
 * 具体包括三件事——
 *  1. 常驻指令（AGENTS.md / CLAUDE.md / llms.txt）注入；
 *  2. repo-map 上下文推导与注入（纯 BM25 或 混合检索）；
 *  3. 上下文压缩与**压缩游标**的跨步复用 / 崩溃恢复（旧缺陷「压缩结果瞬态、每步重复调摘要 LLM」的修复点，审计 P0-1）。
 *
 * 全部外部读取失败一律 fail-closed（跳过该片段），绝不因上下文增强而阻断主流程。
 */
export class StepContextBuilder implements StepContextPort {
  /** 工具 schema 的软 token 预算（超出时非恒可见工具降为 deferred，可经 tool_search 找回）。 */
  private static readonly TOOL_SCHEMA_BUDGET_TOKENS = 12_000;
  /** 消息投影器：把事件日志按角色投影为模型消息列表（注入额外 system 片段）。 */
  private readonly assembler: ContextAssembler;
  private readonly requests: TaskRequestProjection;
  /**
   * 压缩状态游标（V2）：内存持有跨步复用，写回事件日志供崩溃恢复。
   * 消灭旧缺陷「压缩结果瞬态、每步重复调摘要 LLM」（审计 P0-1）。
   */
  private compactionState: CompactionState | undefined;
  /** 无游标退化压缩的「已提示」标记：`compactWithoutHead` 不返回 state，不能靠 `previous` 去重。 */
  private compactionNoticeEmitted = false;
  /** 是否已尝试从事件日志恢复压缩游标（懒恢复，只做一次）。 */
  private stateRestored = false;
  /** 相邻请求前缀复用率测量器（会话级：由 `SessionScopedState` 提供，跨回合复用同一实例）。 */
  private readonly prefixMeter: SessionScopedState['prefixMeter'];
  /** 稳定可见序槽位（M93 `monotonic` 模式：跨回合只增的工具暴露状态；plan/off 模式不消费）。 */
  private readonly toolPlanState: { orderedVisible: string[] };
  /** repo-map 注入器（阶段4-d-3-c：组合根工厂经装配器按回合构造；未装配/关闭 = 不注入，零行为）。 */
  private readonly repoMap: RepoMapInjectorPort | undefined;
  /** 核心运维旋钮：组合根注入的快照（不再自行重读 env；构造体内赋值）。 */
  private readonly flags: RuntimeFlagsPort;
  /**
   * 上一步被**延迟加载**的工具名（按名字升序；空数组 = 本轮没有工具被隐藏）。
   *
   * 存在意义：`tool_search` 虽是唯一找回入口，但模型**不知道自己缺什么**时不会去搜。
   * 2026-10-19 鹈鹕会话实测：`write_file` 被延迟，模型先用 `run_code` + `node -e` 写文件
   * 连撞 5 次沙箱拒绝，直到第 427 秒才想起 `tool_search`——白烧 5.5 分钟。把「本轮没给你哪些
   * 工具」一句话写进上下文，模型就能在**第一步**直接 `tool_search`，而不是盲试。
   */
  private lastDeferredTools: readonly string[] = [];

  /**
   * @param deps 上下文投影输入。代码图和检索服务已按回合装配。
   */
  public constructor(
    private readonly deps: ContextProjectionDeps,
    private readonly exposurePlanner: Pick<ToolExposurePlanner, 'plan'> = defaultExposurePlanner,
  ) {
    this.flags = RuntimeFlags.resolve(deps.flags);
    // 跨回合状态由 Agent 的 `SessionStateStore` 持有（无静态注册表、无 WeakMap）；
    // 直接构造 StepRunner 的测试装配缺省自建，等价于单回合。
    const sessionState = deps.sessionState ?? new SessionScopedState();
    this.prefixMeter = sessionState.prefixMeter;
    this.toolPlanState = sessionState.toolPlan;
    this.assembler = new ContextAssembler(
      deps.fragments,
      deps.attachmentRoot,
      deps.contextWindowTokens,
    );
    this.requests = new TaskRequestProjection(deps.compactor?.estimatorOf?.() ?? new TokenEstimator(),
      deps.contextWindowTokens, message => this.assembler.isRequest(message));
    // 阶段4-d-3-c（ADR-007 第 2 类）：注入器由组合根工厂构造、随 deps 注入（core 不现场 new）；
    // 未注入 = 注入关闭（与 enabled:false / 无工作区根同语义，零行为变更）。
    this.repoMap = deps.repoMap;
  }

  /**
   * 组装模型消息（按需压缩，注入常驻指令与 repo-map）。
   *
   * 消息排序（前缀缓存友好，P_prefix 治理）：
   *   `world_state`（固定碎片）→ 常驻指令（AGENTS.md，同一工作区静态）→ 事件历史 →
   *   **repo-map（尾部动态段）**。
   * 常驻指令与事件历史跨回合稳定，仅尾部 repo-map 每轮随查询变化 ⇒ provider 前缀缓存命中率
   * 从 ~54% 升至 ~81%（受控对照实测，见 `docs/TASK_BOARD.md` 第 22 条）。repo-map 内容不变，
   * 仅从「事件历史之前」移到「之后」——纯缓存优化，零信息损失、默认部署零行为变更。
   *
   * @param overhead 每请求固定开销（本轮可见工具 schema + repo-map 尾段）。
   *   **给了才进预算**：不传即与改造前逐字一致（工具/schema 与尾段都不入账）。
   *   调用方（`StepRunner.requestModel`）先算工具集再调本方法，正是为了把这份开销交进来——
   *   否则长会话会「越过真实窗口才触发压缩」（fail-open 到上游 400）。
   * @param forceCompaction 为 true 时强制压缩（LR-03：端点已报 prompt-too-long，主动压缩后重试）。
   * @returns 投影 + 压缩后发给模型的消息列表（跨步复用压缩游标）。
   */
  public async buildMessages(
    overhead?: RequestOverhead,
    forceCompaction = false,
    notices: readonly string[] = [],
  ): Promise<readonly ModelMessage[]> {
    return this.compose(overhead, forceCompaction, notices, 'persist');
  }

  /**
   * 构造**一次性**消息（压缩只看本次请求，不落压缩游标）。
   *
   * 为什么需要它（2026-12-11 CR P1-3）：回合 token 预算耗尽时，`StepRunner` 会「先压缩再重试」，
   * 但那次压缩的成因是**本回合额度**（下一回合会重置），不是上下文窗口超长。若沿用持久化路径，
   * 压缩游标会被写进事件日志并在后续回合被 `restoreCompactionState` 复用 ⇒ 历史被永久折叠。
   * 本入口强制压缩、**不写任何游标**，也不改动本实例的跨步压缩状态。
   *
   * @param overhead 请求固定开销（工具 schema / 尾段预算）。
   * @returns 压缩后发给模型的消息列表（跨步不残留）。
   */
  public async buildEphemeralMessages(
    overhead?: RequestOverhead,
  ): Promise<readonly ModelMessage[]> {
    return this.compose(overhead, true, [], 'ephemeral');
  }

  /**
   * 组装消息（持久化与一次性两条路径的唯一实现）。
   *
   * @param overhead 请求固定开销。
   * @param forceCompaction 是否强制压缩。
   * @param notices 需要附加到动态尾段的提示。
   * @param statePersistence `'persist'` 写回压缩游标；`'ephemeral'` 不写。
   * @returns 发给模型的消息列表。
   */
  private async compose(
    overhead: RequestOverhead | undefined,
    forceCompaction: boolean,
    notices: readonly string[],
    statePersistence: 'persist' | 'ephemeral',
  ): Promise<readonly ModelMessage[]> {
    const events = this.deps.recorder.allEvents();
    // 常驻指令（静态）放头部，构成稳定前缀缓存锚点；读取失败 fail-closed（返回空）。
    const frontFragments = await this.projectInstructionFragments();
    // 查询派生单遍化（M60 批次收口）：本方法内 repo-map 与检索供给共享一次派生
    // （此前各扫一遍事件日志；effectiveTools 是另一调用时点，见该方法内注释）。
    const taskQuery = TaskQueryDeriver.derive(events);
    // U2：repo-map 是逐轮变化的动态段（查询派生），先计算、后置于消息尾部——见方法 JSDoc 排序说明。
    // 任务形状闸 / 混合检索 / 降档统一由注入器端口负责；失败 fail-closed 返回 null。
    const repoMap = (await this.repoMap?.build(events, taskQuery)) ?? null;
    // M60 检索供给：推入式会话历史片段（off ⇒ deps 缺省 undefined ⇒ 本段整体跳过，字节级不变）。
    // 守卫扫描/预算裁剪/降档/审计留证由 RetrievalContextSupply 负责；此处只负责并入唯一尾消息。
    const retrievalSnippets =
      this.deps.retrievalContext === undefined
        ? []
        : await this.deps.retrievalContext.supply({ events, query: taskQuery });
    const retrievalText = RetrievalSupplyFormat.renderTail(retrievalSnippets);
    // M63 降档阶梯：第 2 级（shapers 激进裁剪）与第 3 级（强制压缩）随降档启用；
    // 缺省两级全关 = 当前行为快照（等价判据钉住）。第 1 级（供给减半 + repo-map degrade）
    // 在各消费点既有实现里，不在此处。
    const degraded = this.deps.budgetDegrade?.shouldDegrade === true;
    const ladder = this.deps.contextPolicy?.degradeLadder;
    const aggressive = forceCompaction || (degraded && ladder?.shapersAggressive === true);
    const compactForce = forceCompaction || (degraded && ladder?.compactionForce === true);
    const projected = this.assembler.build(events, frontFragments);
    const projectedForModel = this.shapeIfEnabled(projected, aggressive);
    const compactor = this.deps.compactor;
    let messages: ModelMessage[];
    let summary: string | undefined;
    if (compactor === undefined) {
      messages = [...projectedForModel];
    } else {
      // V2：懒恢复压缩游标（进程重启/resume 后从事件日志解析最近压缩点，只做一次）。
      if (!this.stateRestored) {
        this.stateRestored = true;
        this.compactionState = this.restoreCompactionState(events);
      }
      const previous = this.compactionState;
      // 固定开销与消息共用同一份预算（工具 schema + **尚未拼入**的尾段：repo-map + 检索供给）。
      const requestOverhead: RequestOverhead = {
        ...(overhead?.maxTokens !== undefined ? { maxTokens: overhead.maxTokens } : {}),
        ...(overhead?.tools !== undefined ? { tools: overhead.tools } : {}),
        ...(repoMap !== null || retrievalText !== null
          ? { trailingText: [repoMap, retrievalText].filter((part) => part !== null).join('\n\n') }
          : {}),
      };
      const result = await compactor.compact(
        projectedForModel,
        previous,
        requestOverhead,
        compactForce,
        this.deps.sessionId,
      );
      if (result.state !== undefined && statePersistence === 'persist') {
        // 游标持久化：写回事件日志（system 事件），崩溃/重启后可恢复，跨步复用摘要。
        // **只在游标变化时写回**：压缩快路径每步都返回**同一个** state，无条件写回会让同一份
        // `ATTESTKERN_COMPACTION_V1`（正文即全文摘要）在长会话里逐步骤增——实测第 4 步的请求体里
        // 已含 4 份摘要副本 + 3 行内部游标标记，白烧 prompt token 并稀释注意力。
        // 恢复只认**最后一条**标记（见 {@link restoreCompactionState}），少写不影响崩溃恢复。
        this.compactionState = result.state;
        if (result.state !== previous) {
          // 引用相等短路（M8-P1）：快路径复用同一 state 对象时编码必相等，旧实现仍双侧
          // `encodeCompactionState`（游标正文即全文摘要）——每步白序列化两份。变化路径才付
          // 编码成本，且写回复用同一份编码（不再第三次编码）。
          const encoded = CompactionStateCodec.encode(result.state);
          if (
            previous === undefined ||
            encoded !== CompactionStateCodec.encode(previous)
          ) {
            this.deps.recorder.system(encoded);
          }
        }
      } else if (statePersistence === 'persist' && result.compacted && previous === undefined && !this.compactionNoticeEmitted) {
        // 无游标路径（head 为空的退化压缩）：只提示一次。
        // 旧判据 `previous === undefined` 恒真（该路径不返回 state）⇒ 每步重复写 system 事件，
        // 进而推高上下文、触发更多压缩，形成自增强回路。
        this.compactionNoticeEmitted = true;
        this.deps.recorder.system(
          HarnessTexts.runtime('compactionNotice', {
            chars: String(result.summary?.length ?? 0),
          }),
        );
      }
      // 注：原先还有一支 `compacted && 游标已存在` 的「复用既有摘要」提示——它每步都写一条
      // 内容相同的 system 事件，是纯粹的逐步骤增噪声（压缩是否发生已由游标事件与 model 快照体现），
      // 故删除该分支。
      summary = result.summary;
      messages = result.compacted || projectedForModel !== projected
        ? this.requests.restore(projected, result.messages, summary) : [...result.messages];
    }
    // 动态段合并为**一条** system 尾消息：repo-map / 检索供给 / 延迟工具清单若各占一条，
    // 会让“上一条请求的尾部”有多个可变元素，前缀复用判据/真实缓存都多断几次。
    this.appendDynamicTail(messages, repoMap, retrievalText, overhead?.tools !== undefined, notices);
    if (compactor) messages = this.requests.fit(messages, overhead, summary);
    // M88：tools 也进前缀测量（provider 前缀以 tools 开头——tools 抖动会让消息复用率
    // 照样报高值而 provider 真实命中坍塌，旧口径看不见这类失效）。
    this.prefixMeter.measure(messages, overhead?.tools, this.deps.recorder.diagnostics);
    return messages;
  }

  /**
   * CTX-01 逃生口：默认开；`ATTESTKERN_CONTEXT_SHAPERS=0` 回到逐字旧行为（便于定位前缀/压缩回归）。
   * @param messages 原始投影消息。
   * @returns 削减后的消息（关闭时原样返回）。
   */
  private shapeIfEnabled(
    messages: readonly ModelMessage[],
    aggressive: boolean,
  ): readonly ModelMessage[] {
    return this.flags.contextShapersEnabled ? this.shape(messages, aggressive) : messages;
  }

  /**
   * CTX-01：在摘要压缩之前先做两层零成本/低成本削减（超长工具结果头尾裁剪、旧工具轮剪枝）。
   * @param messages 原始投影消息。
   * @param aggressive 强制压缩路径才允许改写旧消息（默认只裁最新一条，保前缀缓存）。
   * @returns 削减后的消息（未触发时逐字等于输入）。
   */
  private shape(messages: readonly ModelMessage[], aggressive: boolean): readonly ModelMessage[] {
    const shaped = ContextShapers.apply(messages, {
      ...(this.deps.contextWindowTokens !== undefined
        ? { contextWindowTokens: this.deps.contextWindowTokens }
        : {}),
      aggressive,
    });
    if (shaped.report.trimmedToolResults > 0 || shaped.report.snippedToolResults > 0) {
      log.debug('context.shapers', { ...shaped.report });
    }
    // M94：构建期削减入回合预算账（spill 侧由管线记录；meter 缺省 = 不计量）。
    this.deps.budgetMeter?.recordShaperReport(shaped.report);
    return shaped.messages;
  }

  /**
   * 追加唯一的动态尾部：repo-map、检索供给与延迟工具清单合并，保证相邻请求只改**一条**尾消息。
   * @param messages 当前消息列表（就地追加）。
   * @param repoMap repo-map 文本或 null。
   * @param retrievalText 检索供给尾段文本或 null（M60；顺序固定在 repo-map 之后）。
   * @param hasTools 本轮是否传了工具集（finalize 的 tools:[] 不列延迟工具）。
   * @returns 无返回值。
   */
  private appendDynamicTail(
    messages: ModelMessage[],
    repoMap: string | null,
    retrievalText: string | null,
    hasTools: boolean,
    notices: readonly string[] = [],
  ): void {
    const tail: string[] = [];
    if (repoMap !== null) tail.push(repoMap);
    // M60：检索供给段固定在 repo-map 之后、notices 之前（「回忆参考」语义，优先级低于警示）。
    if (retrievalText !== null) tail.push(retrievalText);
    // M19-d：毒工具诊断提示（上一贴士步骤积累的连败信号）并入同一尾消息，不再多断一次前缀。
    for (const notice of notices) tail.push(notice);
    if (this.lastDeferredTools.length > 0 && hasTools) {
      const shown = this.lastDeferredTools.slice(0, 20).join(', ');
      const more =
        this.lastDeferredTools.length > 20
          ? HarnessTexts.runtime('deferredToolsMore', {
              count: String(this.lastDeferredTools.length),
            })
          : '';
      tail.push(HarnessTexts.runtime('deferredToolsNotice', { shown, more }));
    }
    if (tail.length > 0) messages.push({ role: 'system', content: tail.join('\n\n') });
  }

  /**
   * 读取本工作区的常驻指令，作为消息头部的稳定前缀。
   *
   * 同一工作区内容稳定，放在动态派生信息之前可命中 provider 前缀缓存；
   * 任何读取/解析失败均 fail-closed（返回空数组），绝不因指令文件问题阻断主流程。
   * @returns 指令片段（0 或 1 条）
   */
  private async projectInstructionFragments(): Promise<string[]> {
    if (this.deps.workspaceRoot === undefined || this.deps.projectInstructionsEnabled === false) {
      return [];
    }
    // 阶段4-d-7：常驻指令加载是 IO 服务，只经组合根注入的 loader 端口消费；
    // 缺注入即 fail-closed 返回空（不现场读盘），与「无可用指令」同口径。
    if (this.deps.projectInstructionsLoader === undefined) return [];
    const instructions = await this.deps.projectInstructionsLoader.loadCached({
      workspaceRoot: this.deps.workspaceRoot,
    });
    return instructions === null ? [] : [instructions.content];
  }

  /**
   * 最近一次 {@link buildMessages} 测得的前缀复用率（0–1；首次请求为 undefined）。
   *
   * 供 `StepRunner` 写进 `ModelContextSnapshot.prefixReuseRatio` —— 缓存未命中分因
   * （`CacheMissAttributionAnalyst`）需要这个信号，而它只在请求路径上算得出来。
   * **只读**：不改任何行为，读取方拿不到就是"没测到"，不得当成 0。
   * @returns 复用率；无基准（首次请求）或尚未组装过时为 undefined。
   */
  public get prefixReuseRatioOfLastBuild(): number | undefined {
    return this.prefixMeter.ratio;
  }

  /**
   * 最近一次组装的 tools 前缀复用率（M88）：`prefixReuseRatioOfLastBuild` 的 tools 侧孪生信号。
   * **只读**：不改任何行为，读取方拿不到就是"没测到"，不得当成 0。
   * @returns 复用率；tools 未参与测量（首次请求/未带 tools）时为 undefined。
   */
  public get toolsPrefixReuseRatioOfLastBuild(): number | undefined {
    return this.prefixMeter.toolsRatio;
  }

  /**
   * 发给模型的工具集：直载（listDirect，剔除 deferred）∪ 经 tool_search 发现的延迟加载工具。
   * 按名去重：被发现的工具补充进上下文，使其可被模型真正调用（#M1 延迟加载闭环）。
   *
   * **按需暴露（`ATTESTKERN_TOOL_EXPOSURE`，**默认 `plan`**，2026-10-02 起；`off` 为逃生口）**：
   * 先经 {@link ToolExposurePlanner}
   * 按本轮任务文本判类别相关性，把明显不相关的类别整体降为延迟加载——动机与安全方向见该模块头
   * （Laya 高基数实测：每选项 token 预算即准确率天花板）。三条不可动摇的护栏：
   *   - **被 `tool_search` 发现的工具恒可见**（模型已明确表达需要，不得反悔）；
   *   - **未登记类别的工具恒可见** + **无类别命中即全部可见**（fail-safe，宁多给不少给）；
   *   - **默认 `off` ⇒ 与接线前逐字等价**（零行为变更）。
   * 被延迟的工具并未丢失：`ToolIndex` 建自 `registry.list()`（全部工具），可经 `tool_search` 找回。
   *
   * @returns 去重后的工具定义列表（直载项优先，发现的同名项被丢弃）。
   */
  public effectiveTools(): ToolDefinition[] {
    const direct = this.deps.tools.listDirect?.() ?? this.deps.tools.list();
    const discovered = this.deps.discovery?.list() ?? [];
    const exposed = this.exposeByRelevance(direct);
    const byName = new Map<string, ToolDefinition>();
    for (const tool of exposed) {
      byName.set(tool.name, tool);
    }
    // 已发现的工具保留：模型已经检索过它们，隐藏会直接打断 #M1 闭环。
    // (D4) 但**必须绑定当前工具目录快照**：`ToolDiscovery` 只是按名累积的寄存器，插件/工具在
    // 会话中途卸载（`RegistryToolPort.unregister`，插件热卸载路径）后，它仍持有陈旧 schema；
    // 若无条件并入，模型会拿到一个**已不存在的工具**并调用它 ⇒ 必然失败。
    // 契约：**能核对才绑定，不能核对不丢能力**——
    //   · 目录可查 ⇒ 以目录为准：目录里没有的丢弃；仍在的取目录中的最新定义（不用陈旧副本）；
    //   · 目录不可查（`list` 缺失）⇒ 无从判定陈旧与否，保持既有行为（并入寄存器内容），
    //     否则会在一个无法核实的场景下把 #M1 闭环整体打断。
    const catalog = this.deps.tools.list?.();
    const live =
      catalog === undefined
        ? undefined
        : new Map<string, ToolDefinition>(catalog.map((tool) => [tool.name, tool]));
    for (const tool of discovered) {
      if (byName.has(tool.name)) {
        continue;
      }
      if (live === undefined) {
        byName.set(tool.name, tool);
        continue;
      }
      const current = live.get(tool.name);
      if (current !== undefined) {
        byName.set(tool.name, current);
      }
    }
    // M93 三轮 P3-6：找回路径已把 tool_search 发现的工具并回表内——延迟通知不再误报
    // 「本轮未给 X」（否则尾通知说没给、表里却有，消费者无法对账）。
    const finalNames = new Set(byName.keys());
    if (this.lastDeferredTools.some((name) => finalNames.has(name))) {
      this.lastDeferredTools = this.lastDeferredTools.filter((name) => !finalNames.has(name));
    }
    return [...byName.values()];
  }

  /**
   * 按相关性裁剪直载工具（`ATTESTKERN_TOOL_EXPOSURE=off` 是显式逃生口；默认 `plan`）。
   *
   * 任务文本复用 repo-map 的同一推导（最近至多 3 条 user 消息），**不额外读状态**，
   * 保证同一回合内 repo-map 与工具暴露看到的是同一个查询。
   *
   * @param direct 直载工具定义列表。
   * @returns 裁剪后的工具定义列表（`off` 时与入参同一数组，零成本）。
   */
  private exposeByRelevance(direct: readonly ToolDefinition[]): readonly ToolDefinition[] {
    // 阶段4-d-5：ATTESTKERN_TOOL_EXPOSURE 是启动期旋钮，走注入的 flags 快照（core 不读进程 env）。
    const mode = this.flags.toolExposureMode;
    if (mode === 'off') {
      // M93 三轮 P3-1：off 同时清稳定集——mono→off→mono 从零起算，不复活 off 前的集合。
      this.toolPlanState.orderedVisible = [];
      this.lastDeferredTools = [];
      return direct;
    }
    // T2（2026-10-03）：把工具的**描述 + schema** 一并交给规划器，BM25 检索路才有语料可检索。
    // 为什么必须在这里接：规划器只看名字时，"描述相关但类别没登记"的必需工具捞不回来
    //（判据 ③ 就是钉这件事）。声明了参数却没人传，等于没接线——本仓最高频的缺陷形态。
    const toolTexts = new Map(
      direct.map((tool) => [
        tool.name,
        `${tool.description ?? ''} ${ToolExposurePlanner.schemaTextOf(tool.parameters)}`,
      ]),
    );
    const plan = this.exposurePlanner.plan({
      // M60 同一查询口径：直连 foundation 派生器（原 RepoMapInjector.deriveQueryText 的同一委托）。
      taskText: TaskQueryDeriver.derive(this.deps.recorder.allEvents()),
      tools: direct.map((tool) => tool.name),
      toolTexts,
    });
    // M93 `monotonic` 稳定杠杆：可见集跨回合只增（预算压力才整组重置）——意图乒乓
    // 不再逐回合双向改集，tools 段前缀缓存复用收敛。`plan` 模式走原语义（缺省行为快照）。
    if (mode === 'monotonic') {
      // M93 三轮 P2-1：fail-safe 回合（窗口内无真实 user 意图，如全是注入 nudge）不并入
      // 稳定集——否则「只增」会把整个目录永久吸收，一次退化回合抵消整段裁剪。
      // 该请求仍按 fail-safe 全量送出（宁多给不少给），稳定集保持。
      if (plan.matchedCategories.length === 0) {
        this.lastDeferredTools = [];
        return direct;
      }
      const stable = ToolExposurePlanner.planStable({
        previousOrder: this.toolPlanState.orderedVisible,
        fresh: plan,
        direct,
        budgetTokens: StepContextBuilder.TOOL_SCHEMA_BUDGET_TOKENS,
        // M93 三轮 P2-3：append 为 A/B 优选；被证伪的 asc 对照开关已删除。
        order: 'append',
      });
      this.toolPlanState.orderedVisible = [...stable.stableOrder];
      this.lastDeferredTools = [...stable.deferredNames];
      return stable.visible;
    }
    this.lastDeferredTools = [...plan.deferred];
    const keep = new Set(plan.visible);
    const matched = direct.filter((tool) => keep.has(tool.name));
    // 2026-10-29（A2）：类别/检索只判相关性，不判「装不装得下」。MCP/插件工具后注册会让
    // 可见集无上限增长，这里用 schema token 预算兜住；恒可见工具永不被挤掉。
    const bounded = ToolExposurePlanner.boundBySchemaBudget(
      matched,
      StepContextBuilder.TOOL_SCHEMA_BUDGET_TOKENS,
    );
    this.lastDeferredTools = [
      ...new Set([...this.lastDeferredTools, ...bounded.deferred.map((tool) => tool.name)]),
    ].sort();
    return bounded.visible;
  }

  /**
   * 从事件日志恢复最近一次压缩游标（倒序扫描 system 事件，fail-closed：
   * 格式不符/无压缩点均返回 undefined，走正常压缩路径）。
   *
   * @param events 会话事件日志。
   * @returns 最近一次压缩游标；不存在或格式不符时为 undefined。
   */

  private restoreCompactionState(events: readonly SessionEvent[]): CompactionState | undefined {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = ArrayAt.at(events, i);
      if (e.type !== 'system') {
        continue;
      }
      const content = (e.payload as { content?: string }).content;
      if (typeof content !== 'string' || !content.startsWith('ATTESTKERN_COMPACTION_V1')) {
        continue;
      }
      return CompactionStateCodec.decode(content);
    }
    return undefined;
  }

  /**
   * 回滚后**重新对齐**压缩游标（2026-10-03 第六轮修看板 §8.2）。
   *
   * 为什么需要：`compactionState` 是**进程内**状态，只在构造后首次 `buildMessages` 时从事件日志恢复一次
   * （L101-104）；而 `checkpoint` 回滚会把 `ATTESTKERN_COMPACTION_V1` 游标事件从日志里**截掉** ⇒ 内存游标悬空——
   * 它引用了一个日志中已不存在的折叠点。症状是"同一进程内不对、重启后对了"（重启后新实例会重新恢复），
   * 属最难查的一类。
   *
   * 为什么**不**把 `stateRestored` 置回 false：那会让下一次 `buildMessages` 走"首次恢复"路径并把 `previous`
   * 当 undefined 处理，可能多付一次摘要 LLM 调用（正是本文件 L100-137 注释记录的旧缺陷 P0-1）。
   * 这里**就地重新推导**：把游标换成"截断后日志里的最后一条标记"（没有标记即 undefined）。
   * @returns 无返回值。
   */
  public rewindCompactionState(): void {
    this.stateRestored = true;
    this.compactionState = this.restoreCompactionState(this.deps.recorder.allEvents());
  }
}
