import { timingSafeEqual } from 'node:crypto';

/**
 * 摘要/HMAC 的常量时间比较（单一实现）。
 *
 * 2026-11-07 审计 P3：`hashChainPromotionLedger`、遥测链、插件 HMAC 三处用普通字符串
 * `!==` 比较摘要（按首个差异字符提前返回）。完整性摘要多数是公开值，但注入 HMAC 密钥后
 * 它就是 MAC——比较口径必须一致地走常量时间。
 */
export class DigestEquals {
  /**
   * 摘要的合法形态（十六进制）。
   *
   * 为什么非 hex 直接判不等：`Buffer.from(x, 'hex')` 遇到非法字符会**静默截断**，
   * 两个等长但非 hex 的串（如 `中中` 与 `xx`）都会被解成空 Buffer 而「相等」——
   * 那是 fail-open。本仓摘要恒为 hex，非法形态只能来自畸形输入，一律判不等。
   */
  private static readonly HEX: RegExp = /^[0-9a-fA-F]+$/u;

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 比较两个十六进制摘要（长度不同直接 false，不泄露前缀匹配长度）。
   * @param left 摘要 A（hex）。
   * @param right 摘要 B（hex）。
   * @returns 相等时为 true；任一非十六进制（非法输入）时为 false。
   */
  public static same(left: string, right: string): boolean {
    if (left.length !== right.length || left.length === 0) {
      return false;
    }
    if (!DigestEquals.HEX.test(left) || !DigestEquals.HEX.test(right)) {
      return false;
    }
    try {
      return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
    } catch {
      return false;
    }
  }
}
