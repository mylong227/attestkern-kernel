/** 检查点元信息。 */
export interface CheckpointMeta {
  readonly label: string;
  /** 同标签交替使用两个存储槽，索引落盘后新槽才生效。 */
  readonly alternate?: true;
  readonly ts: string;
  readonly eventCount: number;
  /** 是否包含文件级快照（可用于代码回滚）。 */
  readonly hasFileSnapshot: boolean;
  /** 联合回滚成功后返回实际恢复的范围。原始检查点与旧适配器不含此项。 */
  readonly restored?: 'events-only' | 'events-and-files';
  /** v1 摘要同时绑定会话和标签。旧索引缺少摘要时只允许核对历史。 */
  readonly eventDigest?: string;
  readonly fileDigest?: string;
}
