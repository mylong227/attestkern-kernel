
/**
 * @beta
 * 可注入的等待函数（测试用 no-op 避免真实休眠）。
 */
export type DelayFn = (ms: number) => Promise<void>;
