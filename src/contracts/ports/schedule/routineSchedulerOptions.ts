import type { CronSchedulePort } from './cronSchedulePort.ts';

/** RoutineScheduler 的可选能力。 */
export interface RoutineSchedulerOptions {
  readonly cron?: CronSchedulePort | undefined;
  readonly timezone?: string | undefined;
  /** 同一轮到期任务的最大并发数。 */
  readonly concurrency?: number | undefined;
  /** 跨进程认领租约毫秒数；执行期间会续租。 */
  readonly leaseMs?: number | undefined;
}
