/** cron 表达式校验结论。 */
export type CronValidation =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: string };
