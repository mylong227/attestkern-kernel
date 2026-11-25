
/** 构造器可选项。 */
export interface TraceSpanBuilderOptions {
  /** traceId 生成器（缺省 `randomBytes(16)` 十六进制；测试可注入确定性实现）。 */
  readonly traceIdFactory?: (() => string) | undefined;
  /** spanId 生成器（缺省 `randomBytes(8)` 十六进制；测试可注入确定性实现）。 */
  readonly spanIdFactory?: (() => string) | undefined;
}
