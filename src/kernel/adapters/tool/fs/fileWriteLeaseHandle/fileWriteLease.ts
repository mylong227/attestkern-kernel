/** 写租约（写锁持有期间可用）。 */
export interface FileWriteLease {
  /** 绝对路径。 */
  readonly absolutePath: string;
  /**
   * 读取当前内容。
   * @returns 内容；文件不存在时 undefined。
   */
  read(): Promise<string | undefined>;
  /**
   * 原子写入（不自动备份）。
   * @param content 完整内容。
   * @returns 写入完成。
   */
  write(content: string): Promise<void>;
  /**
   * 把当前内容写到 `<file>.bak`（不存在则跳过）。
   * @returns 备份完成。
   */
  backup(): Promise<void>;
  readonly preservedBom?: boolean;
  readonly backupDigest?: string | undefined;
  /**
   * 删除目标文件（不存在视为成功）。
   * @returns 删除完成。
   */
  remove(): Promise<void>;
  /**
   * 写盘前核对跨进程锁仍属于自己。
   * @returns 无返回值。
   * @throws LockCompromisedError 锁已被接管时抛出。
   */
  guard(): void;
}
