import { TextDecoder } from 'node:util';

/**
 * 输出解码器：优先 UTF-8，**逐行**判定是否回退 GBK（Windows 控制台码页）。
 *
 * 为什么不是整段判定（2026-12-12 CR R4/p19-6）：`\uFFFD` 的合法来源不止「这是 GBK 输出」——
 * ① 输出超限时截断点落在 chunk/多字节字符中间，末字符非法；② 命令本身打印含 U+FFFD 的文本
 * （读入坏字节的文件、`git diff` 二进制、日志里的 replacement char）。旧实现只要整段里出现一个
 * 替换符就丢弃整段 UTF-8 结果、改用 GBK 重解全部字节 ⇒ **全部**中文变乱码且无任何标记。
 *
 * 现在按行（换行字节 `0x0A`，GBK 尾字节不会与它冲突）分段决策，且只在**证据充分**时切 GBK：
 *  - 该行 UTF-8 合法 ⇒ 保留 UTF-8；
 *  - 该行有非法字节，但非法点**之前已经解出过合法的多字节 UTF-8 序列** ⇒ 这是「UTF-8 文本被截断/
 *    混入坏字节」，保留 UTF-8（只有坏字节变成替换符）；
 *  - 该行从**第一个非 ASCII 字节**起就非法 ⇒ 才按 GBK 重解（真 GBK 输出的形态），且 GBK 解出来
 *    仍含替换符时退回 UTF-8（证据不足不切换）。
 * 影响面被限制在真正像 GBK 的那一行，截断损坏不再污染整段输出。
 */
export class OutputDecoder {
  /** UTF-8 解码器。 */
  private readonly utf8 = new TextDecoder('utf-8');
  /** GBK 解码器（运行时不支持该编码时为 undefined）。 */
  private readonly gbk = this.tryDecoder('gbk');

  /**
   * 解码 Buffer。
   * @param buffer 子进程原始输出。
   * @returns 解码后的文本（保留原有换行）。
   */
  public decode(buffer: Buffer): string {
    const lines: string[] = [];
    let start = 0;
    for (let index = 0; index <= buffer.length; index += 1) {
      if (index === buffer.length || buffer[index] === 0x0a) {
        lines.push(this.decodeLine(buffer.subarray(start, index)));
        start = index + 1;
      }
    }
    return lines.join('\n');
  }

  /**
   * 解码单行（不含换行字节）。
   * @param line 该行原始字节。
   * @returns 该行文本。
   */
  private decodeLine(line: Buffer): string {
    const utf8Text = this.utf8.decode(line);
    if (!this.hasReplacement(utf8Text) || this.gbk === undefined) {
      return utf8Text;
    }
    const scan = OutputDecoder.scanUtf8(line);
    // 非法点之前已有合法多字节 UTF-8 ⇒ 是损坏的 UTF-8 行，不是 GBK 行。
    if (scan.sawMultibyte) {
      return utf8Text;
    }
    const gbkText = this.gbk.decode(line);
    // GBK 解出来仍是替换符 ⇒ 证据不足，保留 UTF-8 原样。
    return this.hasReplacement(gbkText) ? utf8Text : gbkText;
  }

  /**
   * 扫描 UTF-8 合法性，返回首个非法字节位置与「非法点之前是否解出多字节序列」。
   *
   * 只需回答两个问题，故不构造解码结果：是否在第一个非 ASCII 字节处就非法（GBK 特征），
   * 以及是否存在「先合法多字节、后出现坏字节」（截断的 UTF-8 特征）。
   * @param buffer 待扫描字节。
   * @returns 扫描结论。
   */
  private static scanUtf8(buffer: Buffer): {
    readonly invalidAt: number;
    readonly sawMultibyte: boolean;
  } {
    let index = 0;
    let sawMultibyte = false;
    while (index < buffer.length) {
      const lead = buffer[index] as number;
      if (lead < 0x80) {
        index += 1;
        continue;
      }
      let continuation: number;
      if (lead >= 0xc2 && lead <= 0xdf) {
        continuation = 1;
      } else if (lead >= 0xe0 && lead <= 0xef) {
        continuation = 2;
      } else if (lead >= 0xf0 && lead <= 0xf4) {
        continuation = 3;
      } else {
        return { invalidAt: index, sawMultibyte };
      }
      if (index + continuation >= buffer.length) {
        return { invalidAt: index, sawMultibyte };
      }
      const second = buffer[index + 1] as number;
      // 过长编码 / 代理区 / 超出 U+10FFFF 的合法起始约束（与 WHATWG UTF-8 解码一致）。
      if (lead === 0xe0 && second < 0xa0) return { invalidAt: index, sawMultibyte };
      if (lead === 0xed && second > 0x9f) return { invalidAt: index, sawMultibyte };
      if (lead === 0xf0 && second < 0x90) return { invalidAt: index, sawMultibyte };
      if (lead === 0xf4 && second > 0x8f) return { invalidAt: index, sawMultibyte };
      for (let offset = 1; offset <= continuation; offset += 1) {
        if (((buffer[index + offset] as number) & 0xc0) !== 0x80) {
          return { invalidAt: index, sawMultibyte };
        }
      }
      sawMultibyte = true;
      index += continuation + 1;
    }
    return { invalidAt: buffer.length, sawMultibyte };
  }

  /**
   * 是否含替换符。
   * @param text 待检查文本。
   * @returns 含 U+FFFD 时为 true。
   */
  private hasReplacement(text: string): boolean {
    return text.includes('\uFFFD');
  }

  /**
   * 尝试构造指定编码解码器（不支持则返回 undefined）。
   * @param encoding 编码名。
   * @returns 解码器或 undefined。
   */
  private tryDecoder(encoding: string): TextDecoder | undefined {
    try {
      return new TextDecoder(encoding);
    } catch {
      return undefined;
    }
  }
}
