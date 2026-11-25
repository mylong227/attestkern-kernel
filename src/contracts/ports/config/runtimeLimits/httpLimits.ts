
/**
 * 运维限制（**超时 / 连接数 / 体积上限**）的配置契约。
 *
 * 只声明数据形状；解析 / 校验 / fail-closed 语义在 `kernel/util/runtimeLimits.ts`
 * （`RuntimeLimits.resolve`：配置 > 环境变量 > `defaults/limits.json` 出厂值）。
 * 放进 contracts 的原因：`OmniHarnessConfig.limits` 是公开配置面的一部分，
 * 契约层不得反向引用内核（依赖规则 1）。
 */

/** HTTP 主服务限制（`limits.http`）。 */
export interface HttpLimits {
  /** 收齐完整 HTTP 头的时限（毫秒）。 */
  readonly headersTimeoutMs: number;
  /** 收齐整段请求的时限（毫秒；SSE 响应阶段不受约束）。 */
  readonly requestTimeoutMs: number;
  /** 并发连接上限（个）。 */
  readonly maxConnections: number;
  /** 请求体总量上限（字节）。 */
  readonly maxBodyBytes: number;
  /** 静态资源缓存条数上限。 */
  readonly staticCacheMaxEntries: number;
  /** 静态资源缓存总字节上限。 */
  readonly staticCacheMaxBytes: number;
}
