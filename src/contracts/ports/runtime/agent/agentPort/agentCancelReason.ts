
/**
 * 回合取消原因（透传给取消令牌并随事件落盘）。
 * `'user'` = 用户主动中止；`'timeout'` = 超时熔断；`'shutdown'` = 进程退出；
 * `{ custom }` = 实现自定义原因（原样记录）。
 */
export type AgentCancelReason = 'user' | 'timeout' | 'shutdown' | { readonly custom: string };
