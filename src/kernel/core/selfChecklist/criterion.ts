
/** 完成判据：验证函数返回 boolean；异步判据用 AsyncCriterion。 */
export interface Criterion {
  readonly id: string;
  readonly desc: string;
  readonly verify: () => boolean | Promise<boolean>;
}
