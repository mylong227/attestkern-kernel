import type { ScheduledJob } from "./scheduledJob.ts";

/** 单会话状态。 */
export interface SessionState {
  readonly id: string;
  readonly queue: ScheduledJob[];
  lastFinish: number;
  active: number;
}
