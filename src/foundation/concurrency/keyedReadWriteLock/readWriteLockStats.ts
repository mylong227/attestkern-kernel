/** 观测快照。 */
export interface ReadWriteLockStats {
  /** 当前有状态的 key 数。 */
  readonly keys: number;
  /** 正在持读锁的总数。 */
  readonly readers: number;
  /** 正在持写锁的总数（0/1 每 key，这里是跨 key 求和）。 */
  readonly writers: number;
  /** 排队等待者总数。 */
  readonly waiters: number;
  /** 历史峰值读者数（同一 key 上同时持有的读者数）。 */
  readonly peakReaders: number;
  /** 历史峰值写者数（跨 key 同时持有的写锁数；同一 key 至多一个）。 */
  readonly peakWriters: number;
}
