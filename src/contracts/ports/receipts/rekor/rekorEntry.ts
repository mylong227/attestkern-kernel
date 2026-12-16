/**
 * Rekor v1 单条只读条目的最小复核输入（直接对应 `GET /api/v1/log/entries/{uuid}` 的响应值）。
 *
 * 字段层级与 Rekor 线上一致：`inclusionProof` / `signedEntryTimestamp` 位于 `verification` 下。
 * `body` 是 base64 编码的规范化 entry body（不可改字节序）；条目 key（uuid）由调用方单独传入
 * 以校验叶哈希绑定。
 */
export interface RekorEntry {
  /** 条目 body（base64；Rekor 返回时已是规范化 JSON 字节）。 */
  readonly body: string;
  /** 集成时间戳（Unix 秒）。 */
  readonly integratedTime: number;
  /** 日志 id（64 位小写 hex）。 */
  readonly logID: string;
  /** 日志索引（0 起）。 */
  readonly logIndex: number;
  /** 校验材料（包含证明 + SET）。 */
  readonly verification: {
    readonly inclusionProof: {
      readonly checkpoint: string;
      readonly hashes: readonly string[];
      readonly logIndex: number;
      readonly rootHash: string;
      readonly treeSize: number;
    };
    /** 签名的条目时间戳（base64 DER ECDSA）。 */
    readonly signedEntryTimestamp: string;
  };
}
