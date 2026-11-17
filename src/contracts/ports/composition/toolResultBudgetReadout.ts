/**
 * 工具结果预算读数（M94）——C4 收口的后半：三处预算决策（spill / trim / snip）的
 * **回合级统一观测面**。
 *
 * 口径单一真源：spill（字节，落盘时）与 trim/snip（字符，构建时）各自留在原实现
 * （机制见 RESEARCH-L §2 对照——Anthropic Context Editing 四组合子与本仓一一对应）；
 * 本契约只做**内核级统一账目**——「本回合工具结果花了/省了多少」，照
 * `ContextCacheReadout` 的形状（单槽最新 + Σ 累计）。
 *
 * 不变量（判据钉住）：**spill 与 trim 不叠加**——已 spill 的结果预览 ≤ previewBytes，
 * 恒低于构建期 trim 阈值，同一内容不会被两处重复处理（重复处理既浪费也不诚实）。
 */
/** 一次回合级预算读数（每回合收尾由 `AgentTurnFinalizer` 冲账；未发生的面如实缺省）。 */
export interface ToolResultBudgetReadout {
  /** 记录时刻（Date.now()）。 */
  readonly recordedAtMs: number;
  /** 本回合被外溢的工具结果条数。 */
  readonly spilledResults?: number | undefined;
  /** 外溢节省的字节数（原文 − 预览，Σ）。 */
  readonly spilledBytesSaved?: number | undefined;
  /** 被头尾裁剪的超大工具结果条数（构建期）。 */
  readonly trimmedToolResults?: number | undefined;
  /** 被头尾裁剪的超大 user/assistant 消息条数（构建期）。 */
  readonly trimmedMessages?: number | undefined;
  /** 被剪掉的旧工具结果条数（aggressive 降档期）。 */
  readonly snippedToolResults?: number | undefined;
  /** 构建期削减节省的字符数（before − after，Σ）。 */
  readonly trimmedCharsSaved?: number | undefined;
}

/** 累计面（Σ 口径；每字段独立累计，只累计**有观测**的读数）。 */
export interface ToolResultBudgetReadoutTotals {
  /** Σ 外溢条数。 */
  readonly spilledResults: number;
  /** Σ 外溢节省字节。 */
  readonly spilledBytesSaved: number;
  /** Σ 构建期裁剪工具结果条数。 */
  readonly trimmedToolResults: number;
  /** Σ 构建期裁剪消息条数。 */
  readonly trimmedMessages: number;
  /** Σ 剪掉的旧工具结果条数。 */
  readonly snippedToolResults: number;
  /** Σ 构建期节省字符。 */
  readonly trimmedCharsSaved: number;
}

/** 工具结果预算读数存放端口（内核级单槽最新值 + 累计面；`AgentTurnFinalizer` 写、`KernelSentinel` 读）。 */
export interface ToolResultBudgetReadoutStore {
  /** 记录一次读数（覆盖式：只保留最新；累计面只累计带观测值的读数）。 */
  record(readout: ToolResultBudgetReadout): void;
  /** 最近一次读数；从未记录为 undefined。 */
  latest(): ToolResultBudgetReadout | undefined;
  /** 累计面（Σ 口径）。从未记录带观测值的读数为 undefined。 */
  totals(): ToolResultBudgetReadoutTotals | undefined;
}
