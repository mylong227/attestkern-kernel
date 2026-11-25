
import type { FileReadLease } from "./fileReadLeaseHandle/fileReadLease.ts";
export type { FileReadLease } from "./fileReadLeaseHandle/fileReadLease.ts";

/** 读租约实现（读锁持有期间可用）。 */
export class FileReadLeaseHandle implements FileReadLease {
  /** 绝对路径。 */
  public readonly absolutePath: string;
  /** 真正的读取入口（由协调器注入；避免租约反向依赖协调器类型）。 */
  private readonly reader: (absolutePath: string, maxBytes?: number) => Promise<string>;

  /**
   * @param absolutePath 绝对路径。
   * @param reader 读取入口（通常绑定协调器的 `readText`）。
   */
  public constructor(
    absolutePath: string,
    reader: (absolutePath: string, maxBytes?: number) => Promise<string>,
  ) {
    this.absolutePath = absolutePath;
    this.reader = reader;
  }

  /**
   * 读取完整内容。
   * @param maxBytes 最大字节数（缺省由读取入口决定）。
   * @returns UTF-8 文本。
   */
  public readText(maxBytes?: number): Promise<string> {
    return this.reader(this.absolutePath, maxBytes);
  }
}
