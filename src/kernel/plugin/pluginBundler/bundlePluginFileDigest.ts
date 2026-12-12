/**
 * 单个载荷文件的摘要登记（2026-12-12 CR2 H1）。
 *
 * `path` 是包内相对路径（含 `plugins/<name>/` 前缀），`sha256` 是文件字节的十六进制摘要。
 * 登记项写进**被签名覆盖的清单**，解包方据此拒绝未声明或被替换的载荷文件。
 */
export interface BundlePluginFileDigest {
  /** 包内相对路径（`plugins/<plugin>/...`）。 */
  readonly path: string;
  /** 文件字节的 SHA-256（小写十六进制）。 */
  readonly sha256: string;
}
