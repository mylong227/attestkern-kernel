
/**
 * @beta
 * 单文件条目。
 */
export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}
