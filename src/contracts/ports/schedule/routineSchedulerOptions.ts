import type { CronSchedulePort } from './cronSchedulePort.ts';

/** RoutineScheduler 的可选能力。 */
export interface RoutineSchedulerOptions {
  readonly cron?: CronSchedulePort | undefined;
  readonly timezone?: string | undefined;
}
