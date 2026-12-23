import { log } from '../../util/api/logging.ts';
import { TOOL_ERROR_CODE } from '../../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolErrorCode } from '../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';
import type { ParsedToolArguments } from "./toolArgumentParser/parsedToolArguments.ts";
export type { ParsedToolArguments } from "./toolArgumentParser/parsedToolArguments.ts";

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
   * 本解析器失败域对应的机读码（R4/p03-3 生产者登记：`invalid-arguments` 此前零生产者）。
   *
   * 值直接引用契约值表常量——不复制字面量，改名即编译失败。
   */
  public static readonly INVALID_ARGUMENTS_CODE: ToolErrorCode = TOOL_ERROR_CODE.invalidArguments;

  /**
   * 解析工具参数 JSON；非法时尝试修复，仍失败则返回空对象（不抛错，保证流不中断）。
   * @param raw wire 层返回的参数 JSON 字符串
   * @returns 解析出的参数对象；JSON 非法或不是对象时返回空对象
   */
  public static parse(raw: string): Record<string, unknown> {
    return ToolArgumentParser.parseDetailed(raw).arguments;
  }

  /**
   * 窄化 **wire 层原值**形态的工具参数（R3-U3「五条通路统一窄化」的单一实现）。
   *
   * 各家协议给出的参数形态不同：OpenAI 兼容是 JSON 字符串（可能缺省/空串），Ollama 可能是
   * 对象或字符串，Gemini 可能直接是对象。此前每个适配器各写一遍 `typeof` 分支（Gemini 一份、
   * Ollama 一份），形状守卫的口径迟早漂移。这里收成一处：
   *  - 缺失 / null / 空串 ⇒ `{}`（**没有参数**，不是解析失败——空串送 JSON.parse 会被判
   *    parseError 从而 fail-closed 拒掉一条合法调用）；
   *  - 字符串 ⇒ {@link parseDetailed}（含可修复路径与 parseError）；
   *  - 普通对象 ⇒ 原样作为参数；
   *  - 其余（数组/标量）⇒ 空对象 + 机读原因的 parseError（交给执行器 fail-closed）。
   * @param raw wire 层参数原值。
   * @returns 参数对象与可选诊断。
   */
  public static parseWireArguments(raw: unknown): ParsedToolArguments {
    if (raw === undefined || raw === null) {
      return { arguments: {} };
    }
    if (typeof raw === 'string') {
      return ToolArgumentParser.parseDetailed(raw);
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      return { arguments: raw as Record<string, unknown> };
    }
    log.warn('model.tool_arguments.invalid_shape', {
      kind: Array.isArray(raw) ? 'array' : typeof raw,
    });
    return {
      arguments: {},
      error: `工具参数不是对象（实际 ${String(Array.isArray(raw) ? 'array' : typeof raw)}）`,
    };
  }

  /**
   * 解析并给出诊断：合法 → `{arguments}`；可修复 → `{arguments, repaired:true}`；
   * 不可修复 → `{arguments:{}, error}`。
   * @param raw wire 层参数 JSON 字符串。
   * @returns 解析结果与诊断。
   */
  public static parseDetailed(raw: string): ParsedToolArguments {    // R3-U3（P2，通路统一窄化）：空参数串 = 「本次调用没有参数」，不是「JSON 解析失败」。
    // 旧实现把 `''` 送进 JSON.parse 失败，然后按不可修复判 parseError ⇒ 执行器 fail-closed
    // 拒绝整条调用：端点省略 `arguments`（无参工具：todo_read / budget_status / list_dir 的
    // 某些端点形态）时，一次合法调用被报成畸形参数。空串与纯空白统一窄化为 `{}`（无参数），
    // 与 Gemini/Ollama 对「缺失参数」的既有口径一致（五条通路同一判据）。
    if (raw.trim() === '') {
      return { arguments: {} };
    }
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
      error: `工具参数不是合法 JSON（长度 ${String(raw.length)}）；原始片段：${String(raw.slice(0, 160))}`,
      errorCode: ToolArgumentParser.INVALID_ARGUMENTS_CODE,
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
      const char = text.charAt(index);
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
        while (next < text.length && /\s/u.test(text.charAt(next))) next += 1;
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
