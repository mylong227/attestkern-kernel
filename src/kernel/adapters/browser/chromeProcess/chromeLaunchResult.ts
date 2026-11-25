
/** 启动结果。 */
export interface ChromeLaunchResult {
  /** DevTools 浏览器级 WebSocket 端点。 */
  readonly webSocketUrl: string;
  /** 调试端口（从端点反解，供 `/json/version` 使用）。 */
  readonly port: number;
}
