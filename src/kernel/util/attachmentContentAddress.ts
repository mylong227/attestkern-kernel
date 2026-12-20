/**
 * 内容寻址附件的**命名与校验口径**（2026-11-08 审计 P2）。
 *
 * 大附件落盘时按 `sha256(bytes)` 命名为 `attachments/<64 hex>.<ext>`；但旧实现写入后
 * 从不校验，撕裂/ENOSPC 留下的半截文件会永久占住这个「内容地址」，水合时被原样
 * base64 送进模型（错误字节被当成合法图片/PDF）。
 *
 * 命名与校验必须共用同一份实现：写入侧用 {@link digestOf} / {@link nameOf} 生成地址，
 * 读取侧用 {@link matches} 复核，两处一旦漂移就会「永远校验不过」或「永远不校验」。
 */
import { createHash } from 'node:crypto';

/** 内容寻址附件名工具（纯静态）。 */
export class AttachmentContentAddress {
  /** SHA-256 十六进制摘要长度（字符）。 */
  public static readonly DIGEST_CHARS = 64;

  /**
   * 内容地址文件名形态：`<64 hex><.扩展名>`（扩展名可选，最多 8 位小写字母数字）。
   * 旧存档里的绝对路径文件名同样按 basename 匹配。
   */
  private static readonly NAME_PATTERN = new RegExp(
    `^([0-9a-f]{${String(AttachmentContentAddress.DIGEST_CHARS)}})(\\.[a-z0-9]{1,8})?$`,
    'u',
  );

  /**
   * 计算字节的 SHA-256 十六进制摘要（内容地址本体）。
   * @param bytes 附件原始字节。
   * @returns 64 位小写十六进制摘要。
   */
  public static digestOf(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
  }

  /**
   * 由字节与扩展名生成内容地址文件名。
   * @param bytes 附件原始字节。
   * @param extension 以点开头的扩展名（如 `.png`；未知类型传 `.bin`）。
   * @returns `<sha256><extension>`。
   */
  public static nameOf(bytes: Uint8Array, extension: string): string {
    return `${AttachmentContentAddress.digestOf(bytes)}${extension}`;
  }

  /**
   * 从文件名解析内容摘要。
   * @param fileName 文件名（调用方负责取 basename，不含目录）。
   * @returns 64 位小写十六进制摘要；文件名不是内容地址形态时为 undefined。
   */
  public static digestFromName(fileName: string): string | undefined {
    return AttachmentContentAddress.NAME_PATTERN.exec(fileName)?.[1];
  }

  /**
   * 校验文件名里的摘要是否与字节一致（fail-closed 的读取侧判据）。
   *
   * 文件名**不是**内容地址形态时返回 true（旧存档/非外置附件无从校验，保持兼容）；
   * 是内容地址形态但摘要不符时返回 false。
   * @param fileName 文件名（不含目录）。
   * @param bytes 实际读到的字节。
   * @returns 摘要一致（或文件名不含摘要）时为 true。
   */
  public static matches(fileName: string, bytes: Uint8Array): boolean {
    const expected = AttachmentContentAddress.digestFromName(fileName);
    if (expected === undefined) return true;
    return expected === AttachmentContentAddress.digestOf(bytes);
  }
}
