/** 获准子进程使用的动态代理端点；令牌只标识代理客户端。 */
export interface EgressProxyEndpoint {
  readonly port: number;
  readonly token: string;
}
