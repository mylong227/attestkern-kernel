import type { ModelAdapterId } from '../model/modelAdapterId/modelAdapterId.ts';
import type { RoutineSchedule } from './routineSchedule.ts';

/** 定时任务定义；scope 用于隔离多个驱动方。 */
export interface Routine {
  readonly name: string;
  /** 每次定义变更分配新身份，旧记录在首次调度时补齐。 */
  readonly definitionId?: string | undefined;
  /** 未决尝试所属的定义，不随编辑迁移。 */
  readonly attemptDefinitionId?: string | undefined;
  /** 最近一次对账的结果。重复通知不能推进其他周期。 */
  readonly resolution?: {
    readonly attemptId: string;
    readonly definitionId?: string | undefined;
    readonly at: number;
    readonly ok: boolean;
    readonly failure: string;
  } | undefined;
  readonly prompt: string;
  readonly modelAdapter: ModelAdapterId;
  readonly schedule: RoutineSchedule;
  readonly lastRun?: number | undefined;
  /** 最近一次尝试开始时间。 */
  readonly lastAttempt?: number | undefined;
  /** 失败退避后的下一允许尝试时间。 */
  readonly nextAttemptAt?: number | undefined;
  /** 连续失败尝试次数；成功或人工标记运行后清零。 */
  readonly attemptCount?: number | undefined;
  /** 最近一次执行失败摘要；成功执行后清空。 */
  readonly lastFailure?: string | undefined;
  /** 达到最大尝试次数后的终态摘要；存在时不再自动调度。 */
  readonly terminalFailure?: string | undefined;
  /** 跨进程执行租约截止时间；仅表示该任务已被某个调度器认领。 */
  readonly leaseUntil?: number | undefined;
  /** 执行租约 fencing id；旧持有者不得续租或提交结果。 */
  readonly leaseId?: string | undefined;
  /** 本次计划周期的稳定 ID；同一周期的重试共享它。 */
  readonly occurrenceId?: string | undefined;
  /** 外部副作用幂等键（与 occurrenceId 同周期稳定）。 */
  readonly idempotencyKey?: string | undefined;
  /** 单次认领的不可变 attempt id；成功后清空。 */
  readonly attemptId?: string | undefined;
  /** 结果未知时必须人工/工具对账；存在即禁止自动认领。 */
  readonly reconcileRequired?: string | undefined;
  readonly id?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly scope?: string | undefined;
  readonly createdAt?: string | undefined;
}
