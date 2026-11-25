
/**
 * 读租约契约与实现（从 `WorkspaceFileCoordinator` 拆出：协调器本身已接近「上帝类」阈值，
 * 租约只是**持有的能力**，不是协调职责）。
 */
export interface FileReadLease {
  /** 绝对路径。 */
  readonly absolutePath: string;
  /**
   * 读取完整内容（同一路径的并发读共享一次盘 IO）。
   * @param maxBytes 最大字节数（超出抛错）。
   * @returns UTF-8 文本。
   */
  readText(maxBytes?: number): Promise<string>;
}
