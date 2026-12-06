import { timingSafeEqual } from 'node:crypto';

/**
 * 摘要/HMAC 的常量时间比较（单一实现）。
 *
 * 2026-11-07 审计 P3：`hashChainPromotionLedger`、遥测链、插件 HMAC 三处用普通字符串
 * `!==` 比较摘要（按首个差异字符提前返回）。完整性摘要多数是公开值，但注入 HMAC 密钥后
 * 它就是 MAC——比较口径必须一致地走常量时间。
 */
export class DigestEquals {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 比较两个十六进制摘要（长度不同直接 false，不泄露前缀匹配长度）。
   * @param left 摘要 A（hex）。
   * @param right 摘要 B（hex）。
   * @returns 相等时为 true。
   */
  public static same(left: string, right: string): boolean {
    if (left.length !== right.length || left.length === 0) {
      return false;
    }
    try {
      return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
    } catch {
      return false;
    }
  }
}
