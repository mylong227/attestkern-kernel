import { createHash } from 'node:crypto';

/** 对已计算好的叶子摘要构建二叉树。奇数层末项直接上提，节点与叶子使用不同前缀。 */
export class MerkleTree {
  public static readonly EMPTY_ROOT: string = createHash('sha256').update(Buffer.from([0])).digest('hex');

  /** 内部节点哈希（hex）。 */
  public static nodeHash(leftHex: string, rightHex: string): string {
    return createHash('sha256')
      .update(Buffer.from([1]))
      .update(Buffer.from(leftHex, 'hex'))
      .update(Buffer.from(rightHex, 'hex'))
      .digest('hex');
  }

  /** 由叶子哈希计算根（奇数上提）。 */
  public static rootOf(leaves: readonly string[]): string {
    if (leaves.length === 0) return MerkleTree.EMPTY_ROOT;
    let level = [...leaves];
    while (level.length > 1) {
      const next: string[] = [];
      for (let index = 0; index < level.length; index += 2) {
        const left = level[index]!;
        const right = level[index + 1];
        // 奇数节点直接上提（不复制末项）。
        next.push(right === undefined ? left : MerkleTree.nodeHash(left, right));
      }
      level = next;
    }
    return level[0]!;
  }
}
