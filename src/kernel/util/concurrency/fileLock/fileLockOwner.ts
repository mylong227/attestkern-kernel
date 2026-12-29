
/** 持锁者信息（写在 `<lock>.lock/owner.json`）。 */
export interface FileLockOwner {
  /** fencing token：每次获取自增；写盘前用它核对锁是否仍属于自己。 */
  readonly token: number;
  /** 每次获取独立生成。旧记录可能没有该字段。 */
  readonly leaseId?: string;
  /** 持有者 pid。 */
  readonly pid: number;
  /** 持有者主机名（跨机器共享存储时用于排障）。 */
  readonly host: string;
  /** 最近一次刷新时刻（毫秒）。 */
  readonly at: number;
}
