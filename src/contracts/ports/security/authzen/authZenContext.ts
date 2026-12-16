/** AuthZEN 请求中的上下文（环境事实：时间、来源、风险信号等）。 */
export interface AuthZenContext {
  /** 请求唯一 id（用于审计关联；缺省由 PEP 生成）。 */
  readonly requestId?: string | undefined;
  /** ISO 8601 时刻；缺失即视为评估出错（PDP 不得用宿主当前时间伪造）。 */
  readonly timestamp?: string | undefined;
  /** 环境属性（信道、IP 段、风险分等）。 */
  readonly attributes?: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined;
}
