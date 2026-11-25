
/** 宿主监听信息（WebDemoHost.listen() 返回形状）。 */
export interface HostListenInfo {
  /** 本宿主监听地址。 */
  url: string;
  /** 实际监听端口（回环分配）。 */
  port: number;
  /** 内核工作台地址（SSE/state/answers 对接面）。 */
  workbenchUrl: string;
  /** 工作台访问令牌。 */
  token: string;
}
