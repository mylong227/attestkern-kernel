/**
 * 宿主日志能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层需要结构化日志与 trace 身份，但不得直连 kernel 的 `log`/`Logger` 实现。
 * 本端口由组合根装配（委托给 kernel 日志基座），协议层只认此契约。
 */
export interface HostLogger {
  /** 记录 debug 级别日志。 */
  debug(msg: string, fields?: Record<string, unknown>): void;
  /** 记录 info 级别日志。 */
  info(msg: string, fields?: Record<string, unknown>): void;
  /** 记录 warn 级别日志。 */
  warn(msg: string, fields?: Record<string, unknown>): void;
  /** 记录 error 级别日志。 */
  error(msg: string, fields?: Record<string, unknown>): void;
  /** 当前异步上下文的 traceId。 */
  currentTrace(): string | undefined;
  /** 为传入的 traceId 生成 UUID（无则随机）。 */
  nextTraceId(provided?: string | undefined): string;
  /** 在带 traceId 的上下文中执行 fn。 */
  withTrace<T>(traceId: string | undefined, fn: () => T): T;
}
