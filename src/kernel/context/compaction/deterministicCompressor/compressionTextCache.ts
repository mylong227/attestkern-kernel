/** 压缩热路径的文本缓存。每个实例独立计量键占用的 UTF-16 码元数，按最近使用顺序淘汰。 */
export class CompressionTextCache<T extends string | number> {
  // 仅限制条数仍可保留 1024 份长文本。单键超过 256 Ki 字符时直接计算，整表至多 1 Mi 字符。
  private static readonly MAX_ENTRIES = 1024;
  private static readonly MAX_KEY_CHARS = 256 * 1024;
  public static readonly MAX_TOTAL_CHARS = 1024 * 1024;

  private readonly entries = new Map<string, T>();
  private keyChars = 0;

  public constructor(private readonly compute: (text: string) => T) {}

  public get(text: string): T {
    const cached = this.entries.get(text);
    if (cached !== undefined) {
      this.entries.delete(text);
      this.entries.set(text, cached);
      return cached;
    }
    const value = this.compute(text);
    if (text.length > CompressionTextCache.MAX_KEY_CHARS) return value;

    this.entries.set(text, value);
    this.keyChars += text.length;
    if (this.overBudget()) {
      for (const oldest of this.entries.keys()) {
        this.entries.delete(oldest);
        this.keyChars -= oldest.length;
        if (!this.overBudget()) break;
      }
    }
    return value;
  }

  /** 只返回当前占用量，不暴露消息内容或可变集合。 */
  public stats() {
    return Object.freeze({ entries: this.entries.size, keyChars: this.keyChars });
  }

  private overBudget(): boolean {
    return this.entries.size > CompressionTextCache.MAX_ENTRIES || this.keyChars > CompressionTextCache.MAX_TOTAL_CHARS;
  }
}
