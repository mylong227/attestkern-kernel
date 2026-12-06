import { inflateSync } from 'node:zlib';

/**
 * PDF 文本提取（ACT-03，2026-10-20）。
 *
 * 无第三方依赖的**尽力**提取：解 FlateDecode 流 + 抠 `Tj`/`TJ` 文本算子。
 * 它不是完整 PDF 引擎：扫描件（纯图片）、对象流、复杂编码会提取为空——此时调用方
 * 必须如实告诉模型“这是扫描件/提取失败”，不能把空串当正文。
 */
export class PdfTextExtractor {
  /** 单个 FlateDecode 流的解压上限（字节；2026-11-10 安全审计）。 */
  public static readonly MAX_INFLATED_BYTES = 32 * 1024 * 1024;

  /** 整份 PDF 提取文本的总字符上限（防多流叠加）。 */
  public static readonly MAX_OUTPUT_CHARS = 4 * 1024 * 1024;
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
    const streamPattern = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamPattern.exec(raw)) !== null) {
      const header = raw.slice(Math.max(0, match.index - 300), match.index);
      let data = Buffer.from(match[1]!, 'latin1');
      if (/\/FlateDecode/.test(header)) {
        try {
          // 解压上限（2026-11-10 安全审计）：PDF 流是外部输入，压缩炸弹可把堆打穿。
          data = inflateSync(data, { maxOutputLength: PdfTextExtractor.MAX_INFLATED_BYTES });
        } catch {
          continue;
        }
      }
      const text = PdfTextExtractor.fromContentStream(data.toString('latin1'));
      if (text !== '') parts.push(text);
      totalChars += text.length;
      if (totalChars > PdfTextExtractor.MAX_OUTPUT_CHARS) {
        truncated = true;
        break;
      }
    }
    const body = parts
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    // 截断必须显式告知（2026-11-10 信息保全）：宁可多一行标记，不让调用方把截断当全文。
    return truncated ? body + `\n\n…[PDF 文本超过提取上限，已截断；完整内容请查看原文件]` : body;
  }

  /**
   * 从内容流里抠出 `Tj` / `TJ` 文本。
   * @param stream 内容流（latin1 解码）。
   * @returns 文本。
   */
  private static fromContentStream(stream: string): string {
    const out: string[] = [];
    for (const match of stream.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/g)) {
      out.push(PdfTextExtractor.decode(match[0].replace(/\)\s*Tj$/, '').slice(1)));
    }
    for (const match of stream.matchAll(/\[(.*?)\]\s*TJ/gs)) {
      const inner = match[1]!;
      for (const piece of inner.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
        out.push(PdfTextExtractor.decode(piece[0].slice(1, -1)));
      }
    }
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * 解码 PDF 字符串转义（`\n` / 括号 / 八进制）。
   * @param text 原始字符串。
   * @returns 解码文本。
   */
  private static decode(text: string): string {
    return text
      .replace(/\\([nrtbf()\\])/g, (_all, ch: string) => {
        const map: Record<string, string> = {
          n: '\n',
          r: '\r',
          t: '\t',
          b: '\b',
          f: '\f',
          '(': '(',
          ')': ')',
          '\\': '\\',
        };
        // 正则只放行 map 里列出的转义字符，查表必命中（`!` 是类型收口）。
        return map[ch]!;
      })
      .replace(/\\([0-7]{1,3})/g, (_all, oct: string) =>
        String.fromCharCode(Number.parseInt(oct, 8)),
      );
  }
}
