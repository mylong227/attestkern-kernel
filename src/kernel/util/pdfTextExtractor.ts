import { inflateSync } from 'node:zlib';

/**
 * PDF 文本提取（ACT-03，2026-10-20）。
 *
 * 无第三方依赖的**尽力**提取：解 FlateDecode 流 + 抠 `Tj`/`TJ` 文本算子。
 * 它不是完整 PDF 引擎：扫描件（纯图片）、对象流、复杂编码会提取为空——此时调用方
 * 必须如实告诉模型“这是扫描件/提取失败”，不能把空串当正文。
 *
 * ## 为什么全部改成手写扫描（2026-12-12 CR4）
 *
 * PDF 字节由第三方控制。旧实现的 `stream\r?\n([\s\S]*?)\r?\nendstream`、
 * `\[(.*?)\]\s*TJ` 与 `\((?:\\.|[^\\()])*\)\s*Tj` 都是带惰性/嵌套量词的正则：
 * 一份「有 `(` 没有 `)`」「有 `[` 没有 `]`」的畸形流就能让引擎逐位回溯，单份文件
 * 即可挂死事件循环。现在按字符单遍扫描（当前字节只看常数次），任何输入都是线性时间。
 */
export class PdfTextExtractor {
  /** 单个 FlateDecode 流的解压上限（字节；2026-11-10 安全审计）。 */
  public static readonly MAX_INFLATED_BYTES = 32 * 1024 * 1024;

  /** 整份 PDF 提取文本的总字符上限（防多流叠加）。 */
  public static readonly MAX_OUTPUT_CHARS = 4 * 1024 * 1024;

  /** `stream` 关键字长度（扫描游标用）。 */
  private static readonly STREAM_KEYWORD = 'stream';
  /** `endstream` 关键字长度（扫描游标用）。 */
  private static readonly ENDSTREAM_KEYWORD = 'endstream';
  /** PDF 字符串里的单字符转义表。 */
  private static readonly NAMED_ESCAPES: Readonly<Record<string, string>> = {
    n: '\n',
    r: '\r',
    t: '\t',
    b: '\b',
    f: '\f',
    '(': '(',
    ')': ')',
    '\\': '\\',
  };

  /**
   * 从 PDF 字节中提取文本（ACT-03）。
   *
   * `unpdf` 已随媒体栈移除（CHANGELOG M4），这里只保留零依赖实现；保留 async 形态是因为
   * 调用方接口按异步读取设计，后续接入 PDF.js 之类增强无需改签名。
   * @param buffer PDF 原始字节。
   * @returns 提取到的文本（可能为空串）。
   */
  public static async extractAsync(buffer: Buffer): Promise<string> {
    return PdfTextExtractor.extract(buffer);
  }

  /**
   * 从 PDF 字节中提取文本。
   * @param buffer PDF 原始字节。
   * @returns 提取到的文本（可能为空串）。
   */
  public static extract(buffer: Buffer): string {
    const raw = buffer.toString('latin1');
    const parts: string[] = [];
    let totalChars = 0;
    let truncated = false;
    let cursor = 0;
    for (;;) {
      const range = PdfTextExtractor.nextStream(raw, cursor);
      if (range === undefined) {
        break;
      }
      cursor = range.next;
      const header = raw.slice(Math.max(0, range.keyword - 300), range.keyword);
      let data = Buffer.from(raw.slice(range.dataStart, range.dataEnd), 'latin1');
      if (header.includes('/FlateDecode')) {
        try {
          // 解压上限（2026-11-10 安全审计）：PDF 流是外部输入，压缩炸弹可把堆打穿。
          data = inflateSync(data, { maxOutputLength: PdfTextExtractor.MAX_INFLATED_BYTES });
        } catch {
          continue;
        }
      }
      const text = PdfTextExtractor.fromContentStream(data.toString('latin1'));
      if (text !== '') {
        parts.push(text);
      }
      totalChars += text.length;
      if (totalChars > PdfTextExtractor.MAX_OUTPUT_CHARS) {
        truncated = true;
        break;
      }
    }
    const body = parts
      .join('\n')
      .replace(/\n{3,}/gu, '\n\n')
      .trim();
    // 截断必须显式告知（2026-11-10 信息保全）：宁可多一行标记，不让调用方把截断当全文。
    return truncated ? body + `\n\n…[PDF 文本超过提取上限，已截断；完整内容请查看原文件]` : body;
  }

  /**
   * 从 `from` 起找到下一个 `stream … endstream` 数据区（单遍、无回溯）。
   *
   * @param raw PDF 原文（latin1）。
   * @param from 起始下标。
   * @returns 关键字位置、数据区起止与下一个扫描点；再无流时为 undefined。
   */
  private static nextStream(
    raw: string,
    from: number,
  ): { keyword: number; dataStart: number; dataEnd: number; next: number } | undefined {
    let at = raw.indexOf(PdfTextExtractor.STREAM_KEYWORD, from);
    while (at >= 0) {
      // `stream` 必须是行首关键字（排除 `endstream` 里的子串）。
      const previous = at === 0 ? '\n' : raw.charAt(at - 1);
      if (previous === '\n' || previous === '\r') {
        const dataStart = PdfTextExtractor.dataStartOf(raw, at);
        if (dataStart !== undefined) {
          const end = PdfTextExtractor.dataEndOf(raw, dataStart);
          if (end !== undefined) {
            return { keyword: at, dataStart, dataEnd: end.dataEnd, next: end.next };
          }
        }
      }
      at = raw.indexOf(PdfTextExtractor.STREAM_KEYWORD, at + PdfTextExtractor.STREAM_KEYWORD.length);
    }
    return undefined;
  }

  /**
   * `stream` 关键字之后的数据起点（`\r\n` 或 `\n` 之后）。
   * @param raw PDF 原文。
   * @param keyword `stream` 关键字下标。
   * @returns 数据起点；不是合法流头时 undefined。
   */
  private static dataStartOf(raw: string, keyword: number): number | undefined {
    const after = keyword + PdfTextExtractor.STREAM_KEYWORD.length;
    if (raw.startsWith('\r\n', after)) {
      return after + 2;
    }
    return raw.charAt(after) === '\n' ? after + 1 : undefined;
  }

  /**
   * 从数据起点找 `endstream`（数据区以它前面的 `\r?\n` 结束）。
   * @param raw PDF 原文。
   * @param dataStart 数据起点。
   * @returns 数据终点与 `endstream` 之后的下标；找不到时为 undefined。
   */
  private static dataEndOf(
    raw: string,
    dataStart: number,
  ): { dataEnd: number; next: number } | undefined {
    const at = raw.indexOf(PdfTextExtractor.ENDSTREAM_KEYWORD, dataStart);
    if (at < 0) {
      return undefined;
    }
    let dataEnd = at;
    if (dataEnd > dataStart && raw.charAt(dataEnd - 1) === '\n') {
      dataEnd -= 1;
      if (dataEnd > dataStart && raw.charAt(dataEnd - 1) === '\r') {
        dataEnd -= 1;
      }
    }
    return { dataEnd, next: at + PdfTextExtractor.ENDSTREAM_KEYWORD.length };
  }

  /**
   * 从内容流里抠出 `Tj` / `TJ` 文本（单遍扫描：括号字面量 + 数组聚合）。
   * @param stream 内容流（latin1 解码）。
   * @returns 文本。
   */
  private static fromContentStream(stream: string): string {
    const out: string[] = [];
    /** 当前 `[` 内累积的字符串（`TJ` 数组）。 */
    let array: string[] | undefined;
    let index = 0;
    while (index < stream.length) {
      const ch = stream.charAt(index);
      if (ch === '[' && array === undefined) {
        array = [];
        index += 1;
        continue;
      }
      if (ch === ']' && array !== undefined) {
        const pieces = array;
        array = undefined;
        index = PdfTextExtractor.skipSpaces(stream, index + 1);
        if (stream.startsWith('TJ', index)) {
          out.push(...pieces);
          index += 2;
        }
        continue;
      }
      if (ch !== '(') {
        index += 1;
        continue;
      }
      const literal = PdfTextExtractor.literalOf(stream, index);
      index = literal.next;
      if (array !== undefined) {
        array.push(literal.text);
        continue;
      }
      const after = PdfTextExtractor.skipSpaces(stream, index);
      if (stream.startsWith('Tj', after)) {
        out.push(literal.text);
        index = after + 2;
      }
    }
    return out.join(' ').replace(/\s+/gu, ' ').trim();
  }

  /**
   * 读取一个 `( … )` 字面量字符串（转义原样保留给 {@link decode} 统一处理）。
   * @param stream 内容流。
   * @param at `(` 的下标。
   * @returns 解码后的文本与结束后的下标。
   */
  private static literalOf(stream: string, at: number): { text: string; next: number } {
    const raw: string[] = [];
    let index = at + 1;
    while (index < stream.length) {
      const ch = stream.charAt(index);
      if (ch === '\\') {
        const next = stream.charAt(index + 1);
        if (next === '') {
          index += 1;
          break;
        }
        raw.push(ch, next);
        index += 2;
        continue;
      }
      if (ch === ')') {
        index += 1;
        break;
      }
      raw.push(ch);
      index += 1;
    }
    return { text: PdfTextExtractor.decode(raw.join('')), next: index };
  }

  /**
   * 跳过空白（内容流里的算子常在换行/空格之后）。
   * @param stream 内容流。
   * @param from 起始下标。
   * @returns 首个非空白字符的下标。
   */
  private static skipSpaces(stream: string, from: number): number {
    let index = from;
    while (index < stream.length && /\s/u.test(stream.charAt(index))) {
      index += 1;
    }
    return index;
  }

  /**
   * 解码 PDF 字符串转义（`\n` / 括号 / 八进制）。
   * @param text 原始字符串。
   * @returns 解码文本。
   */
  private static decode(text: string): string {
    return text
      .replace(/\\([nrtbf()\\])/gu, (_all, ch: string) => PdfTextExtractor.NAMED_ESCAPES[ch] ?? ch)
      .replace(/\\([0-7]{1,3})/gu, (_all, oct: string) =>
        String.fromCharCode(Number.parseInt(oct, 8)),
      );
  }
}
