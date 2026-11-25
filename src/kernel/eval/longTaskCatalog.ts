/**
 * 长任务评测契约（2026-10-24，P0-2）。
 *
 * 解决的问题：`harnessAb` 的内置任务只覆盖「写文件 + 读取确认」这类短任务；长时程能力
 * （结构化进度、收尾检查清单、跨 context window 的稳定状态）没有可机械验收的回归集。
 *
 * 本文件只放**纯逻辑/可复用件**（任务清单校验、口径汇总、隔离沙箱、验证执行、transcript、
 * CLI 参数与 skip 判定、自检），执行入口是 `scripts/eval/longTasks.mjs`：
 *  - `pass@k` / `pass^k` / `tokensPerSolved` **直接复用** `src/kernel/eval/abMetrics.ts` 的 `AbMetrics`；
 *  - 每任务在**独立临时 git 仓库**里跑（fixture 复制，不污染仓库工作区）；
 *  - 任务 JSON 里必须有 `verifyCommand` 与 `expectedFiles`——没有机械验收不算成功；
 *  - 无凭据时 `LongTaskRunPlan.skipReason` 给出显式 skipped 理由，绝不 mock 冒充真实跑分。
 *
 * 诚实边界：20 个 fixture 是**本仓自建的合成任务**（不是 SWE-bench/Terminal-Bench 分数），
 * 用来做「harness 改动是否真的改变长任务表现」的回归判据；任务规模小于真实外部基准。
 */

export type { LongTaskAggregate } from "./longTaskCatalog/longTaskAggregate.ts";
export { LongTaskCatalog } from "./longTaskCatalog/longTaskCatalog.ts";
export type { LongTaskCliOptions } from "./longTaskCatalog/longTaskCliOptions.ts";
export type { LongTaskFailureBreakdown } from "./longTaskCatalog/longTaskFailureBreakdown.ts";
export { LongTaskFailureBreakdownCounter } from "./longTaskCatalog/longTaskFailureBreakdownCounter.ts";
export { LongTaskMetrics } from "./longTaskCatalog/longTaskMetrics.ts";
export type { LongTaskRun } from "./longTaskCatalog/longTaskRun.ts";
export { LongTaskRunPlan } from "./longTaskCatalog/longTaskRunPlan.ts";
export { LongTaskSandbox } from "./longTaskCatalog/longTaskSandbox.ts";
export type { LongTaskSandboxOptions } from "./longTaskCatalog/longTaskSandboxOptions.ts";
export type { LongTaskSelfCheckItem } from "./longTaskCatalog/longTaskSelfCheckItem.ts";
export type { LongTaskSelfCheckReport } from "./longTaskCatalog/longTaskSelfCheckReport.ts";
export { LongTaskSessionUsage } from "./longTaskCatalog/longTaskSessionUsage.ts";
export type { LongTaskSpec } from "./longTaskCatalog/longTaskSpec.ts";
export type { LongTaskTaskSummary } from "./longTaskCatalog/longTaskTaskSummary.ts";
export { LongTaskTranscripts } from "./longTaskCatalog/longTaskTranscripts.ts";
export type { LongTaskValidation } from "./longTaskCatalog/longTaskValidation.ts";
export { LongTaskVerify } from "./longTaskCatalog/longTaskVerify.ts";
export type { LongTaskVerifyResult } from "./longTaskCatalog/longTaskVerifyResult.ts";

export { LongTaskSelfCheck } from "./longTaskCatalog/longTaskSelfCheck.ts";
