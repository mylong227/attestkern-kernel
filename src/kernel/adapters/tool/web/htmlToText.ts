/**
 * HTML → 纯文本（`web_fetch` 的正文提取，无第三方依赖）。
 *
 * 为什么不用正则"删掉所有标签"了事：那样会把 `<script>`/`<style>` 的**内容**整段留下，
 * 网页里最大块的噪声（压缩后的 JS）反而最先涌进上下文。因此顺序是：
 * ① 先整块删掉 `script`/`style`/注释；② 把块级标签换成换行（保住段落感）；
 * ③ 抽出链接（`text (URL)`）与标题（`# 标题`）这类**语义信号**（不丢 href / 层级）；
 * ④ 剥掉剩余标签；⑤ 解实体码；⑥ 收敛空白。
 *
 * ## 为什么是手写单遍扫描（2026-12-12 CR4）
 *
 * 这里处理的是**第三方可控**的网页内容。旧实现的标签/链接正则带 `[^>]*?` 与惰性
 * `[\s\S]*?`：遇到没有 `>` 的输入（`'<a href="' + 'a'.repeat(1e6)`）会逐位回溯，
 * 单页即可把事件循环挂死（且不可取消）。改成单遍字符扫描后每段最多看一遍，
 * 任何输入都是线性时间。
 */

import { createRequire } from 'node:module';

/** 整块丢弃的标签（内容也不保留）。 */
const DROPPED_BLOCKS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'svg',
]);

/** 标题标签 → 层级。 */
const HEADING_LEVELS: ReadonlyMap<string, number> = new Map([
  ['h1', 1],
  ['h2', 2],
  ['h3', 3],
  ['h4', 4],
  ['h5', 5],
  ['h6', 6],
]);

/** 需要制造换行的结束标签。 */
const BLOCK_END: ReadonlySet<string> = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
]);

/** 常见命名实体。 */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&mdash;': '—',
  '&ndash;': '–',
  '&hellip;': '…',
};

/**
 * HTML 转文本（无状态，纯静态）。
 */
export class HtmlToText {
  /**
   * 提取 HTML 可读文本（优先 Mozilla Readability，失败/过短时回退内置扫描）。
   *
   * @param html 原始 HTML。
   * @returns 正文文本。
   */
  public static async convertAsync(html: string): Promise<string> {
    const article = await HtmlToText.withReadability(html);
    return article !== undefined && article.length >= 40 ? article : HtmlToText.convert(html);
  }

  /**
   * 用 Readability + linkedom 抽主文章；缺失/失败/过短时返回 undefined。
   * @param html 原始 HTML。
   * @returns 正文文本或 undefined。
   */
  private static async withReadability(html: string): Promise<string | undefined> {
    try {
      const require = createRequire(import.meta.url);
      const { parseHTML } = require('linkedom') as {
        parseHTML(html: string): { document: unknown };
      };
      const { Readability } = require('@mozilla/readability') as {
        Readability: new (
          document: unknown,
          options: { charThreshold: number },
        ) => { parse(): { textContent?: string } | null };
      };
      const { document } = parseHTML(html);
      const parsed = new Readability(document, { charThreshold: 50 }).parse();
      const text = parsed?.textContent?.replace(/\n{3,}/g, '\n\n').trim();
      return text === undefined || text === '' ? undefined : text;
    } catch {
      return undefined;
    }
  }

  /**
   * 提取 HTML 的可读文本。
   *
   * @param html 原始 HTML 片段。
   * @returns 纯文本（块级结构保留为换行、链接与标题语义保留、实体已解码、连续空行已收敛）。
   */
  public static convert(html: string): string {
    return HtmlToText.collapse(HtmlToText.decodeEntities(HtmlToText.stripMarkup(html)));
  }

  /**
   * 单遍扫描剥掉标签并按标签种类产出换行/列表/单元格/标题/链接信号。
   *
   * 每个字符最多被看常数次；`script`/`style` 这类整块丢弃的内容用「找下一个同名结束
   * 标签」直接跳过（仍是线性），彻底没有可回溯结构。
   *
   * @param html 原始 HTML。
   * @returns 已剥标签、尚未解实体与收敛空白的文本。
   */
  private static stripMarkup(html: string): string {
    const out: string[] = [];
    let index = 0;
    /** 当前 `<a>` 的 href（HTML 不允许嵌套 `<a>`，单层即可）。 */
    let linkHref: string | undefined;
    while (index < html.length) {
      if (html.charAt(index) !== '<') {
        out.push(html.charAt(index));
        index += 1;
        continue;
      }
      if (html.startsWith('<!--', index)) {
        const end = html.indexOf('-->', index + 4);
        index = end < 0 ? html.length : end + 3;
        continue;
      }
      const close = html.indexOf('>', index + 1);
      if (close < 0) {
        // 没有 `>` 的尾巴不是标签（旧正则同样不吞它）：原样保留，扫描到此结束。
        out.push(html.slice(index));
        break;
      }
      const tag = html.slice(index + 1, close);
      index = close + 1;
      if (tag.startsWith('!') || tag.startsWith('?')) {
        continue; // doctype / 处理指令
      }
      const closing = tag.startsWith('/');
      const body = closing ? tag.slice(1) : tag;
      const name = HtmlToText.tagNameOf(body);
      if (name === '') {
        continue;
      }
      if (!closing && DROPPED_BLOCKS.has(name)) {
        index = HtmlToText.skipDroppedBlock(html, index, name);
        out.push(' ');
        continue;
      }
      if (name === 'a') {
        if (closing) {
          const href = linkHref;
          linkHref = undefined;
          if (href !== undefined && /^https?:\/\//iu.test(href.trim())) {
            out.push(` (${href.trim()})`);
          }
        } else {
          linkHref = HtmlToText.hrefOf(body);
        }
        continue;
      }
      if (closing) {
        if (BLOCK_END.has(name)) {
          out.push('\n');
        } else if (name === 'td' || name === 'th') {
          out.push(' | ');
        }
        continue;
      }
      if (name === 'br' || name === 'hr') {
        out.push('\n');
        continue;
      }
      if (name === 'li') {
        out.push('\n- ');
        continue;
      }
      const level = HEADING_LEVELS.get(name);
      if (level !== undefined) {
        out.push(`\n${'#'.repeat(level)} `);
      }
    }
    return out.join('');
  }

  /**
   * 跳过整块丢弃的标签内容（`script`/`style`…），返回其结束标签之后的下标。
   *
   * @param html 原始 HTML。
   * @param from 起始标签之后的下标。
   * @param name 标签名（小写）。
   * @returns 结束标签之后的下标；没有结束标签时为文本末尾（噪声不进上下文）。
   */
  private static skipDroppedBlock(html: string, from: number, name: string): number {
    let at = html.indexOf('</', from);
    while (at >= 0) {
      const close = html.indexOf('>', at + 2);
      if (close < 0) {
        return html.length;
      }
      if (HtmlToText.tagNameOf(html.slice(at + 2, close)) === name) {
        return close + 1;
      }
      at = html.indexOf('</', close + 1);
    }
    return html.length;
  }

  /**
   * 读取标签名（首个字母开头的字母/数字序列，小写）。
   * @param body 标签内容（结束标签已去 `/`）。
   * @returns 标签名；无法识别时为空串。
   */
  private static tagNameOf(body: string): string {
    const match = /^[A-Za-z][A-Za-z0-9]*/u.exec(body);
    return match === null ? '' : match[0].toLowerCase();
  }

  /**
   * 从标签内容里取 `href` 属性值（单引号/双引号/裸值三种写法）。
   * @param body 标签内容。
   * @returns 原值（未 trim）；无该属性时 undefined。
   */
  private static hrefOf(body: string): string | undefined {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/iu.exec(body);
    if (match === null) {
      return undefined;
    }
    return match[1] ?? match[2] ?? match[3] ?? '';
  }

  /**
   * 解码实体（命名实体表 + 数字/十六进制实体）。
   *
   * @param text 含实体的文本。
   * @returns 解码后的文本。
   */
  private static decodeEntities(text: string): string {
    return text
      .replace(/&#x([0-9a-f]+);/giu, (_all, hex: string) =>
        HtmlToText.fromCodePoint(Number.parseInt(hex, 16)),
      )
      .replace(/&#(\d+);/gu, (_all, dec: string) =>
        HtmlToText.fromCodePoint(Number.parseInt(dec, 10)),
      )
      .replace(/&[a-z]+;/giu, (entity) => NAMED_ENTITIES[entity.toLowerCase()] ?? entity);
  }

  /**
   * 码点转字符（越界/非法时返回空串，绝不抛错）。
   *
   * @param code 码点。
   * @returns 对应字符。
   */
  private static fromCodePoint(code: number): string {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
      return '';
    }
    try {
      return String.fromCodePoint(code);
    } catch {
      return '';
    }
  }

  /**
   * 收敛空白：逐行去尾空白、压缩行内连续空格、连续空行最多保留一个。
   *
   * @param text 已剥标签的文本。
   * @returns 规整后的文本。
   */
  private static collapse(text: string): string {
    const lines = text
      .split('\n')
      .map((line) => line.replace(/[ \t ]+/gu, ' ').trim())
      .filter((line, index, all) => line !== '' || (index > 0 && all[index - 1] !== ''));
    return lines.join('\n').trim();
  }
}
