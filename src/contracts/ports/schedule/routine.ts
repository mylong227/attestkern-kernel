import type { ModelAdapterId } from '../model/modelAdapterId/modelAdapterId.ts';
import type { RoutineSchedule } from './routineSchedule.ts';

/** 定时任务定义；scope 用于隔离多个驱动方。 */
export interface Routine {
  readonly name: string;
  readonly prompt: string;
  readonly modelAdapter: ModelAdapterId;
  readonly schedule: RoutineSchedule;
  readonly lastRun?: number | undefined;
  /** 最近一次执行失败摘要；成功执行后清空。 */
  readonly lastFailure?: string | undefined;
  /** 跨进程执行租约截止时间；仅表示该任务已被某个调度器认领。 */
  readonly leaseUntil?: number | undefined;
  /** 执行租约 fencing id；旧持有者不得续租或提交结果。 */
  readonly leaseId?: string | undefined;
  readonly id?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly scope?: string | undefined;
  readonly createdAt?: string | undefined;
}
