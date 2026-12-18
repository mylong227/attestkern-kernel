/** 检查点元信息。 */
export interface CheckpointMeta {
  readonly label: string;
  readonly ts: string;
  readonly eventCount: number;
  /** 是否包含文件级快照（可用于代码回滚）。 */
  readonly hasFileSnapshot: boolean;
  /** v1 摘要同时绑定会话和标签。旧索引缺少摘要时只允许核对历史。 */
  readonly eventDigest?: string;
  readonly fileDigest?: string;
}
