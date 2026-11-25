
/**
 * 缓存未命中的分因。
 *
 * `hit` 不是"未命中"，但它必须留在同一个枚举里：否则调用方拿到 `undefined` 时
 * 分不清"命中了"与"没信号"，又回到"一个数字说不清"的老问题。
 */
export type CacheMissCause =
  | 'hit'
  | 'not-reported'
  | 'cold-start'
  | 'prefix-rewrite'
  | 'ttl-expired'
  | 'unknown';
