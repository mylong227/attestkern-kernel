/** cron 下一次触发时刻结论；`null` 表示表达式合法但永不匹配。 */
export type CronNextRun =
  | {
      readonly ok: true;
      readonly atMs: number | null;
      readonly timezone: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };
