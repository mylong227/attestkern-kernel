import type { ModelAdapterId } from '../model/modelAdapterId/modelAdapterId.ts';
import type { RoutineSchedule } from './routineSchedule.ts';

/** 定时任务定义；scope 用于隔离多个驱动方。 */
export interface Routine {
  readonly name: string;
  readonly prompt: string;
  readonly modelAdapter: ModelAdapterId;
  readonly schedule: RoutineSchedule;
  readonly lastRun?: number | undefined;
  readonly id?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly scope?: string | undefined;
  readonly createdAt?: string | undefined;
}
