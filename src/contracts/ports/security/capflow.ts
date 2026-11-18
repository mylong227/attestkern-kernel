
/**
 * 来源能力枚举（M59 CapFlow）：由工具来源信任级（`ToolOutputTrust`）推导的**会话级能力**。
 *
 * - `untrusted-external`：外部网络类工具（web_fetch/web_search/mcp_ 前缀等）与未登记工具的
 *   结果——注入攻击的标准入口；
 * - `untrusted-content`：文件/记忆类工具的结果——内容可能含外部污染或用户之外的第二事实源。
 */
/**
 * 来源能力枚举（M59 CapFlow）：推导自工具来源信任级与检索注入面的**会话级能力**。
 *
 * - `untrusted-external`：外部网络类工具（web_fetch/web_search/mcp_ 前缀等）与未登记工具的
 *   结果——注入攻击的标准入口；
 * - `untrusted-content`：文件/记忆类工具的结果——内容可能含外部污染或用户之外的第二事实源；
 * - `injected-untrusted`（M68）：**检索供给注入面**（M60）注入上下文的片段——内容来自
 *   会话历史/语料，未经本轮工具执行就已进入注意力，独立于工具来源授能力；
 * - `inherited-untrusted`（M105）：**委托边继承标记**（跨代理 provenance 保持，
 *   arXiv 2610.05640）——subagent 派生放行时若父会话携带不可信能力，子树即被标记
 *   「本会话指令信道来自父代合成，可能内嵌工具衍生内容」；标签随委托链保持而非逐
 *   代理重置（信任标签单调只增）。
 */
export type SourceCapability =
  | 'untrusted-external'
  | 'untrusted-content'
  | 'injected-untrusted'
  | 'inherited-untrusted';

/** 策略动作（M99 起 `require-approval` 落地为真确认门：enforce 档走 ApprovalPort 取人工/策略确认）。 */
export type CapFlowAction = 'deny' | 'require-approval';

/** 一条声明式规则：来源能力命中 + sink 工具命中 ⇒ 动作。 */
export interface CapFlowRule {
  /** 来源能力（规则命中的必要条件之一）。 */
  readonly source: SourceCapability;
  /** sink 工具名集合（精确名；`mcp_` 前缀按前缀通配）。 */
  readonly sinks: readonly string[];
  /** 命中动作。 */
  readonly action: CapFlowAction;
}

/** 一次评估的结论（机读；拒绝时 detail 含规则 id 与来源集）。 */
export interface CapFlowDecision {
  /** true = 策略要求拦截（enforce 档拒绝；shadow 档留证放行）。 */
  readonly blocked: boolean;
  /**
   * 命中规则的动作（M99 review-r14 P1-3，两档都带——shadow 观测面据此可回答
   * 「若切 enforce 会产生多少确认弹框/拦截」，容量与疲劳度信号不再丢失）。
   */
  readonly action?: CapFlowAction | undefined;
  /**
   * true = 确认门（M99）：命中 `require-approval` 规则且 enforce 档——调用方应走
   * 审批端口（`ApprovalPort.decide`，`source: 'capflow-confirm'` 旁路缓存）取得
   * 人工/策略确认，allow 放行 / deny 拒绝；shadow 档恒不出该字段（shadow =
   * 只观察不改行为，确认信号经 `action` 字段承载）。与 `blocked` 互斥（同一次
   * 评估只会命中一条规则）。
   */
  readonly requireApproval?: boolean | undefined;
  /** 命中的规则 id（命中时必填）。 */
  readonly ruleId?: string | undefined;
  /** 命中的来源能力。 */
  readonly source?: SourceCapability | undefined;
  /** 人读细节（已脱敏）。 */
  readonly detail?: string | undefined;
}

/** 评估入参（执行器在一切门禁之前调用）。 */
export interface CapFlowAssessInput {
  /** 待执行工具名。 */
  readonly name: string;
}

/**
 * CapFlow 评估端口：执行前查询「当前来源能力集 × 该工具」的策略裁决；执行成功后回授观察。
 *
 * 实现纪律（见 kernel/security/capflowPolicy.ts / capabilityLedger.ts）：
 * - 评估必须**纯同步只读**（在一切 await 门禁之前）；
 * - observe 只增不减（能力跨回合累积——会话事实源）；
 * - 实现不得抛错（assess 内部 fail-soft：策略实现异常按放行 + 告警处理，诊断不崩执行）。
 */
export interface CapFlowPort {
  /** 执行前评估。 */
  assess(input: CapFlowAssessInput): CapFlowDecision;
  /** 工具执行成功后回授（按来源信任级授能力）。 */
  observe(toolName: string): void;
  /**
   * 注入面回授（M68，可选）：检索供给（M60）向上下文注入片段时授予
   * `injected-untrusted` 能力——独立于工具执行来源。可选方法：不支持注入面
   * 观测的既有第三方实现可省略（行为退化为 v1 只按工具来源授能力）。
   */
  observeInjection?(): void;
  /**
   * 指令信道完整性评估（M103，可选，Multi-CaMeL `instruction-channel integrity`
   * verbatim 可判子集）：对**进程内派生型工具调用**（M108 起 = IN_PROCESS_DERIVED_
   * TOOL_NAMES 四入口——subagent/run_workflow/run_goal/run_plan）的指令信道文本
   * （task/goal/spec 步骤 prompts，逐条）检测是否携带本会话工具输出的 verbatim 片段
   * （boundary laundering）。enforce 档命中 ⇒ `blocked:true` 决策；shadow 档留证放行；
   * off / 无不可信能力 ⇒ 放行。可选方法：既有第三方实现可省略（派生调用不做 CFI
   * 检查，行为不变）。
   */
  assessInstructionChannel?(input: CapFlowInstructionInput): CapFlowDecision;
  /**
   * 委托边继承标记（M105，可选，跨代理 provenance 保持）：进程内派生调用（M108 起
   * 四入口）在 CapFlow 层放行时调用——若当前会话携带任一不可信能力，台账授予
   * `inherited-untrusted`（信任标签随委托链保持而非逐代理重置）。与
   * {@link assessInstructionChannel} 各自独立可选（review-r16 P2-1：只实现其一不得
   * 静默丢另一个）。后续门禁再拒时标记仍生效——污点单调只增（M100 同向），被拒委托
   * 无子会话，标记只收敛本会话后续动作的规则面（保守有据）。可选方法：既有第三方
   * 实现可省略（继承标记维度缺席，行为退化为 M100 时的能力传播面）。
   */
  observeInherited?(): void;
}

/** 指令信道完整性评估入参（M103；M106 增继承源）。 */
export interface CapFlowInstructionInput {
  /** 派生型调用的一条指令信道原文（task/goal/步骤 prompt——执行器逐条传入）。 */
  readonly task: string;
  /** 本回合工具输出原文列表（调用方截取最近 N 条；空 = 无从泄漏）。 */
  readonly recentOutputs: readonly string[];
  /**
   * 继承指令信道原文（M106，可选）：委托边显式携带的父代指令信道文本——**仅当台账
   * 携带 `inherited-untrusted`** 时并入洗白源（信任方向：顶层 user 是可信主 voices 永不
   * 入源；继承标记 = 「本会话指令信道来自父代合成」的机器可判证据）。可选：第三方实现
   * 可忽略。覆盖面（M108 起）：subagent/run_workflow/run_goal 三边 CFI+stamp+继承源
   * 三面在位；run_plan 无逐调用文本仅 stamp（继承源经 WorkflowRunner 覆盖）；
   * run_workflow resume 续跑档 prompts 在存档内不在本次实参——CFI 盲区已登记
   * （review-r17 P2-1）；delegate 外部 worker 豁免。
   */
  readonly inheritedSources?: readonly string[];
}
