/** 通过守卫后的链字段（`seq`/`prev`/`hash` 三者齐全）。 */
export interface ChainFields {
  /** 链序号（从 1 递增）。 */
  readonly seq: number;
  /** 上一条记录哈希（首条为创世前驱）。 */
  readonly prev: string;
  /** 本条哈希。 */
  readonly hash: string;
}
