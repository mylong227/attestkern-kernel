/** 定时任务调度表达式。 */
export type RoutineSchedule =
  | { readonly kind: 'interval'; readonly minutes: number }
  | { readonly kind: 'cron'; readonly expr: string };
