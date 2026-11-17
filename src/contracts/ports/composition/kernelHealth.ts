/**
 * 内核哨兵健康报告契约（M55）：嵌入者一次 `kernel.diagnostics()` 拿到的机读结论。
 *
 * 两条纪律：
 *  1. **absent ≠ degraded**——能力未配置是 `absent`（如实，非病）；探测到的异常才是
 *     `degraded`（病，必带机读问题码）；
 *  2. **fail-soft 不静默**——哨兵自身的子探测抛错 ⇒ 该分区 `degraded` +
 *     `SENTINEL_SECTION_FAILED`（诊断器绝不能成为第二个故障源，但也绝不吞错）。
 */

/** 单分区健康状态。 */
export type KernelHealthStatus = 'ok' | 'degraded' | 'absent';

/** 单条问题（机读码 + 人读细节）。 */
export interface KernelHealthProblem {
  /** 机读问题码（如 `TELEMETRY_CHAIN_BROKEN` / `SENTINEL_SECTION_FAILED`）。 */
  readonly code: string;
  /** 人读细节（已脱敏，不含密钥/正文）。 */
  readonly detail: string;
}

/** 单分区报告。 */
export interface KernelHealthSection {
  /** 分区名（`receipts` / `telemetry` / `budget` / `sessions` / `plugins` / `sandbox`）。 */
  readonly name: string;
  /** 状态。 */
  readonly status: KernelHealthStatus;
  /** 问题清单（ok/absent 时为空）。 */
  readonly problems: readonly KernelHealthProblem[];
  /** 分区明细（形状随分区；机器可读，缺省无）。 */
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
}

/** 六分区之一：回执链。 */
export interface ReceiptsHealthDetail extends Record<string, unknown> {
  readonly issuerId: string;
  /** 链条数。 */
  readonly count: number;
  readonly signed: boolean;
  readonly anchored: boolean;
  readonly persisted: boolean;
}

/** 六分区之一：遥测链。 */
export interface TelemetryHealthDetail extends Record<string, unknown> {
  /** 链校验结论（ok/broken/null=旧格式）。 */
  readonly chainOk: boolean | null;
  readonly count: number;
}

/** 六分区之一：预算。 */
export interface BudgetHealthDetail extends Record<string, unknown> {
  /** 配置的硬预算（USD）；未配置为 undefined。 */
  readonly limitUsd: number | undefined;
  /** 已花费（BudgetedModel 在位时如实）。 */
  readonly spentUsd: number | undefined;
  /** 剩余（同上）。 */
  readonly remainingUsd: number | undefined;
  /** 全局预算是否已超。 */
  readonly exceeded: boolean | undefined;
}

/** 六分区之一：会话。 */
export interface SessionsHealthDetail extends Record<string, unknown> {
  /** 在跑会话 id（哨兵只读，不取消）。 */
  readonly running: readonly string[];
}

/** 六分区之一：插件栈。 */
export interface PluginsHealthDetail extends Record<string, unknown> {
  readonly count: number;
}

/** 六分区之一：沙箱。 */
export interface SandboxHealthDetail extends Record<string, unknown> {
  readonly name: string;
}

/** context 分区（M61 引入，M64/M94 扩展）：语义召回诚实标记 + prompt cache 读数 + 工具结果预算读数。 */
export interface ContextHealthDetail extends Record<string, unknown> {
  /** 语义召回：requested=配置/env 请求；active=嵌入端口实际在位。requested&&!active ⇒ SEMANTIC_RECALL_DEGRADED。 */
  readonly semanticRecall: { readonly requested: boolean; readonly active: boolean };
  /** 最近一次 prompt cache 读数（M64；从未观测为缺省——absent ≠ degraded）。 */
  readonly cache?: {
    readonly recordedAtMs: number;
    readonly prefixReuseRatio?: number | undefined;
    readonly promptTokens?: number | undefined;
    readonly cachedPromptTokens?: number | undefined;
  } | undefined;
  /** 最近一次工具结果预算读数（M94；回合级 spill/trim/snip 统一账目；从未观测为缺省）。 */
  readonly budget?: {
    readonly recordedAtMs: number;
    readonly spilledResults?: number | undefined;
    readonly spilledBytesSaved?: number | undefined;
    readonly trimmedToolResults?: number | undefined;
    readonly trimmedMessages?: number | undefined;
    readonly snippedToolResults?: number | undefined;
    readonly trimmedCharsSaved?: number | undefined;
  } | undefined;
}

/** 内核哨兵健康报告（`kernel.diagnostics()` 的返回值）。 */
export interface KernelHealthReport {
  /** 生成时刻（ISO）。 */
  readonly generatedAt: string;
  /** 内核版本（package.json 同源）。 */
  readonly version: string;
  /** 进程存活时长（毫秒）。 */
  readonly uptimeMs: number;
  /** 分区（固定序：receipts/telemetry/budget/sessions/plugins/sandbox/context）。 */
  readonly sections: readonly KernelHealthSection[];
  /** 一行人读摘要（`ok` / `degraded(分区:码,…)`），嵌入者可直接打日志。 */
  readonly summary: string;
}
