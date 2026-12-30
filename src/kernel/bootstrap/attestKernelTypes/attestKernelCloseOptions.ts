
/**
 * `close()` 的收口选项（M116）。
 *
 * close 的契约是「尽力收尾」而非「无限等挂死回合」：先取消在跑回合，再**有界等待**
 * 回合收尾（cancelled 回合把尾部事件/回执落完），超时落 warn 继续收口——挂死工具
 * 由工具看门狗兜底，close 不设第二套长等待。
 */
export interface AttestKernelCloseOptions {
  /**
   * drain 有界等待上限（毫秒，缺省 10,000）：超过即落 `embed.close.drain_timeout` warn
   * 并继续收口（在跑回合的收尾不再被等待）。
   */
  readonly drainTimeoutMs?: number | undefined;
  /** 包含 drain、资源释放与审计刷新的总时限。默认沿用 drain 缺省时限。 */
  readonly timeoutMs?: number | undefined;
  /** 要求配置持久签名回执及签证，且必要出口全部成功收口。 */
  readonly requireAudit?: boolean | undefined;
}
