import { log } from '../../util/logger.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 参数解析结果（`error` 非空表示不可修复，调用方必须 fail-closed）。 */
export interface ParsedToolArguments {
  /** 解析出的参数对象；不可修复时为空对象。 */
  readonly arguments: Record<string, unknown>;
  /** 不可修复的错误说明；可修复或本来合法时为 undefined。 */
  readonly error?: string | undefined;
  /** 是否经过了修复（观测用）。 */
  readonly repaired?: boolean | undefined;
}

/**
 * 模型工具参数的 JSON 解析器（wire → 对象）。
 *
 * 两个模型适配器（OpenAI 兼容 / Ollama）拿到工具参数的方式不同（字符串 vs 分片累积），
 * 但「JSON 非法时如何裁决」的语义必须相同。抽到一处，避免只有一边补了审计 D5
 * 的留痕、另一边又退回静默空参数。
 *
 * 2026-10-28：非法 JSON 不再静默回退 `{}` 后照常执行——先做**确定性修复**（围栏/尾逗号/
 * 未闭合字符串与括号），修不好则把 `error` 交给 `ToolCall.parseError`，由执行器 fail-closed
 * 拒绝并在工具结果里给出可行动原因。空参数执行写类工具是比"报错"危险得多的失败方向。
 */
export class ToolArgumentParser {
  /**
   * 解析工具参数 JSON；非法时尝试修复，仍失败则返回空对象（不抛错，保证流不中断）。
   * @param raw wire 层返回的参数 JSON 字符串
   * @returns 解析出的参数对象；JSON 非法或不是对象时返回空对象
   */
  public static parse(raw: string): Record<string, unknown> {
    return ToolArgumentParser.parseDetailed(raw).arguments;
  }

  /**
   * 解析并给出诊断：合法 → `{arguments}`；可修复 → `{arguments, repaired:true}`；
   * 不可修复 → `{arguments:{}, error}`。
   * @param raw wire 层参数 JSON 字符串。
   * @returns 解析结果与诊断。
   */
  public static parseDetailed(raw: string): ParsedToolArguments {
    const direct = ToolArgumentParser.asObject(raw);
    if (direct !== undefined) {
      return { arguments: direct };
    }
    const repairedText = ToolArgumentParser.repair(raw);
    const repaired = repairedText === raw ? undefined : ToolArgumentParser.asObject(repairedText);
    if (repaired !== undefined) {
      log.info('model.tool_arguments.repaired', {
        raw: raw.slice(0, 200),
        rawLength: raw.length,
      });
      return { arguments: repaired, repaired: true };
    }
    // 静默 {} 会让工具带空参数执行且根因不可归因（审计 D5），必须留痕并交给执行器拒绝。
    log.warn('model.tool_arguments.invalid_json', {
      raw: raw.slice(0, 200),
      rawLength: raw.length,
    });
    return {
      arguments: {},
      error: KernelTexts.get('toolArgumentParser.parseDetailed.error.1', { arg0: String(raw.length), arg1: String(raw.slice(0, 160)) }),
    };
  }

  /**
   * 尝试把文本解析为「非数组对象」。
   * @param text JSON 文本。
   * @returns 对象；非法/非对象时为 undefined。
   */
  private static asObject(text: string): Record<string, unknown> | undefined {
    try {
      const parsed: unknown = JSON.parse(text);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 确定性修复常见 wire 畸形：
   *  - Markdown 代码围栏；
   *  - 单引号（仅当全文没有双引号）；
   *  - 尾逗号；
   *  - 被截断的字符串 / 对象 / 数组（补引号与闭合括号）。
   * @param raw 原始文本。
   * @returns 修复后的文本（可能仍非法）。
   */
  private static repair(raw: string): string {
    let text = raw.trim();
    text = text
      .replace(/^```(?:json)?\s*/iu, '')
      .replace(/```$/u, '')
      .trim();
    if (text === '') return text;
    // 只在完全没有双引号时把单引号转双引号，避免破坏合法字符串里的撇号。
    if (!text.includes('"')) text = text.replace(/'/gu, '"');
    text = ToolArgumentParser.dropTrailingCommas(text);
    return ToolArgumentParser.closeUnbalanced(text) ?? text;
  }

  /**
   * 删除**字符串之外**的尾逗号（`{"a":1,}` → `{"a":1}`）。
   *
   * 为什么不用正则（2026-11-15 M80）：旧实现 `/,\s*([}\]])/` 会改到字符串内容
   * （`{"text":"a, }b",}` 被改成 `"a }b"`）——修复本身静默篡改参数，比不修更危险。
   * 这里逐字符扫描并跟踪字符串/转义状态，只动结构层的逗号。
   * @param text 待修复文本。
   * @returns 去掉结构层尾逗号后的文本。
   */
  private static dropTrailingCommas(text: string): string {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index] ?? '';
      if (inString) {
        out += char;
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        out += char;
        continue;
      }
      if (char === ',') {
        let next = index + 1;
        while (next < text.length && /\s/u.test(text[next] ?? '')) next += 1;
        const following = text[next];
        // 后面紧跟闭括号或已到结尾（截断）都属结构层尾逗号。
        if (following === '}' || following === ']' || following === undefined) continue;
      }
      out += char;
    }
    return out;
  }

  /**
   * 补全未闭合的字符串与括号（简单栈，不处理转义外的语义修复）。
   *
   * 括号**类型不匹配**（`{"a":1]`）时返回 undefined：宁可判为不可修复交给执行器拒绝，
   * 也不拼出一个「看起来合法」的对象（2026-11-15 M80）。
   * @param text 待补全文本。
   * @returns 补全后的文本；括号不匹配时为 undefined。
   */
  private static closeUnbalanced(text: string): string | undefined {
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (const char of text) {
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === '{') stack.push('}');
      else if (char === '[') stack.push(']');
      else if (char === '}' || char === ']') {
        if (stack.pop() !== char) return undefined;
      }
    }
    let out = text;
    if (inString) out += '"';
    while (stack.length > 0) out += stack.pop();
    return out;
  }
}
