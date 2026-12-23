import { KeyedReadWriteLock } from '../../../../../foundation/concurrency/keyedReadWriteLock.ts';

/** 观测快照。 */
export interface WorkspaceFileCoordinatorStats {
  /** 进程内锁计数。 */
  readonly locks: ReturnType<KeyedReadWriteLock['stats']>;
  /** 正在单飞的读请求数。 */
  readonly inflightReads: number;
  /** 累计写临界区数。 */
  readonly writes: number;
  /** 累计写等待次数（拿到锁之前发生过等待）。 */
  readonly waits: number;
}
