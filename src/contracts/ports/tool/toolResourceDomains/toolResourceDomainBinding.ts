
/** 一条工具→资源域绑定。 */
export interface ToolResourceDomainBinding {
  /** 域名（跨会话互斥的键）。 */
  readonly domain: string;
  /** 锁模式：`write` = 互斥；`read` = 共享（多读者并行）。 */
  readonly mode: 'read' | 'write';
}
