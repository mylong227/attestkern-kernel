
/**
 * 单条事件的包含证明（RFC 6962 风格：奇数节点直接上提，不做末项复制）。
 *
 * 为什么不做「复制末项」（Bitcoin 风格）：复制会让不同事件数产生相同根，
 * 攻击者可借重复末项构造等价根（CVE-2012-2459 同类问题）。上提 + 叶子/内部域分离
 * 让「事件数」成为根的一部分语义，证书里的 `eventCount` 再显式绑定一次。
 */
export interface MerkleInclusionProof {
  /** 事件下标（0 起）。 */
  readonly index: number;
  /** 事件总数（证明按该树形计算）。 */
  readonly eventCount: number;
  /** 兄弟哈希（自底向上；上提层没有兄弟时为空）。 */
  readonly siblings: readonly string[];
  /** 计算出的根（应与证书根一致）。 */
  readonly root: string;
}
