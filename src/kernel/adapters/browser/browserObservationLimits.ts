/**
 * 浏览器观测/快照的有界口径（R5/p23-4 单一来源）。
 *
 * 页面脚本可以 `for (i=0;i<100;i++) console.log('x'.repeat(10*1024*1024))`——只限**条数**
 * 不等于内存有界（一条就能到十 MB 级）。CDP 侧早已按「条数 + 单条字符」双上界收敛，Playwright
 * 侧却只有条数上限、ARIA 快照更是把整棵树原样返回。两套引擎同一口径收进本类：
 *  - 观测条数上限 {@link MAX_ENTRIES}；
 *  - 单条观测字符上限 {@link MAX_ENTRY_CHARS}（超出截断并标记）；
 *  - ARIA 快照整体字符上限 {@link MAX_SNAPSHOT_CHARS}（逐行也按单条口径截断）。
 *
 * 值取 80 / 2000 / 8192：与 CDP 侧既有口径一致（同口径是这次修复的目的），8192 足够覆盖
 * 常规页面的可访问性树摘要，又不会让恶意页面把内核内存顶穿。
 */
export class BrowserObservationLimits {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 观测（console / 失败请求）保留条数上限。 */
  public static readonly MAX_ENTRIES = 80;
  /** 单条观测的字符上限（超出即截断并追加标记）。 */
  public static readonly MAX_ENTRY_CHARS = 2_000;
  /** ARIA 快照整体字符上限（超出即截断并追加标记）。 */
  public static readonly MAX_SNAPSHOT_CHARS = 8_192;

  /** 截断标记（机读可 grep，也让人一眼看出不是完整内容）。 */
  public static readonly TRUNCATED_MARK = '…[单条已截断]';
  /** ARIA 快照的截断标记。 */
  public static readonly SNAPSHOT_TRUNCATED_MARK = '…[快照已截断]';

  /**
   * 截断单条观测文本。
   * @param line 原始文本。
   * @returns 至多 {@link MAX_ENTRY_CHARS} 字符的文本（超出时带标记）。
   */
  public static clampEntry(line: string): string {
    return line.length > BrowserObservationLimits.MAX_ENTRY_CHARS
      ? `${line.slice(0, BrowserObservationLimits.MAX_ENTRY_CHARS)}${BrowserObservationLimits.TRUNCATED_MARK}`
      : line;
  }

  /**
   * 有界 push（单条截断 + 条数上限，超出丢最旧）。
   * @param list 目标数组。
   * @param line 新行。
   * @returns 无返回值。
   */
  public static pushBounded(list: string[], line: string): void {
    list.push(BrowserObservationLimits.clampEntry(line));
    if (list.length > BrowserObservationLimits.MAX_ENTRIES) list.shift();
  }

  /**
   * 截断 ARIA 快照整体文本。
   * @param text 快照全文。
   * @returns 至多 {@link MAX_SNAPSHOT_CHARS} 字符的文本（超出时带标记）。
   */
  public static clampSnapshot(text: string): string {
    return text.length > BrowserObservationLimits.MAX_SNAPSHOT_CHARS
      ? `${text.slice(0, BrowserObservationLimits.MAX_SNAPSHOT_CHARS)}${BrowserObservationLimits.SNAPSHOT_TRUNCATED_MARK}`
      : text;
  }
}
