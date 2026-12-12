import type { ReceiptPrefixSignatureInput } from "./receiptPrefixSignature/receiptPrefixSignatureInput.ts";
export type { ReceiptPrefixSignatureInput } from "./receiptPrefixSignature/receiptPrefixSignatureInput.ts";

/**
 * 「已整体复核过的磁盘前缀」签名（R4/p04-5）。
 *
 * 为什么需要：`reconcileWithDisk` 每次 append 都会跑，逐条复算全链是 O(n²)；但「文件没变」
 * 时又不必复算。签名一致即证明该前缀在上一次全量复核之后未被改写。
 *
 * 四个维度缺一不可：
 * - `count`：内存记账的条数（前缀的语义边界）；
 * - `size`：文件字节数（追加/截断必变）；
 * - `mtimeMs`：修改时间；
 * - `ctimeMs`：**元数据变更时间**——普通写入无法把它回拨（`utimes` 只能改 atime/mtime），
 *   因此「等长改写 + 回拨 mtime」这种低成本伪装也会被多一个维度挡住。
 *
 * 任何一项不符即退回全量逐条衔接校验（fail-closed 的保守方向）。
 */
export class ReceiptPrefixSignature {
  /** 前缀条数（= 内存记账条数）。 */
  public readonly count: number;
  /** 文件字节数。 */
  public readonly size: number;
  /** 修改时间（毫秒）。 */
  public readonly mtimeMs: number;
  /** 元数据变更时间（毫秒）。 */
  public readonly ctimeMs: number;

  /**
   * @param count 前缀条数。
   * @param size 文件字节数。
   * @param mtimeMs 修改时间（毫秒）。
   * @param ctimeMs 元数据变更时间（毫秒）。
   */
  public constructor(count: number, size: number, mtimeMs: number, ctimeMs: number) {
    this.count = count;
    this.size = size;
    this.mtimeMs = mtimeMs;
    this.ctimeMs = ctimeMs;
  }

  /**
   * 用当前磁盘状态判定签名是否仍然成立。
   * @param input 当前 `fstat` 读到的条数/大小/时间。
   * @returns 四维全等时为 true（可走快路径，跳过全量复核）。
   */
  public matches(input: ReceiptPrefixSignatureInput): boolean {
    return (
      this.count === input.count &&
      this.size === input.size &&
      this.mtimeMs === input.mtimeMs &&
      this.ctimeMs === input.ctimeMs
    );
  }
}
