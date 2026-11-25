
/** Merkle 叶子：单条会话事件。 */
export interface MerkleLeaf {
  /** 事件在流中的下标（0 起）。 */
  readonly index: number;
  /** 叶子哈希（hex）。 */
  readonly hash: string;
}
