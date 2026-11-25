
/**
 * 断言验证选项（2026-11-11 审计 P2：新鲜度校验——签名永不过期 = 截获一次可永久重放）。
 */
export interface AgentAssertionVerifyOptions {
  /**
   * 断言时间戳与验证时钟的最大允许偏差（毫秒，双向）。缺省 5 分钟；
   * 显式 `0` 关闭新鲜度校验（不推荐——等同回到可无限重放）。
   */
  readonly maxAgeMs?: number | undefined;
  /** 验证时钟（测试注入；缺省当前时刻）。 */
  readonly now?: Date | undefined;
}
