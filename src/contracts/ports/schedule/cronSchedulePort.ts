import type { CronNextRun } from './cronNextRun.ts';
import type { CronValidation } from './cronValidation.ts';

/** 可注入的 cron 计算端口；核心只依赖接口，不绑定第三方实现。 */
export interface CronSchedulePort {
  validate(expression: string): CronValidation;
  nextRunAt(expression: string, afterMs: number, timezone?: string): CronNextRun;
}
