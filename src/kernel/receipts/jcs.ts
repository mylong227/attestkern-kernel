/**
 * RFC 8785 JSON Canonicalization Scheme（JCS）——零依赖实现。
 *
 * 为什么需要：回执链的哈希建立在**规范化字节**上（`SHA256(JCS(payload))`）。
 * `JSON.stringify` 保持插入键序，两个「语义相同」的 JSON 会产生不同字节——
 * 收证方重算哈希必然失败。JCS 与 IETF draft-marques-asqav-compliance-receipts
 * 的规范化要求逐字节对齐。
 *
 * 实现口径（RFC 8785 §3）：
 *  - **原始类型**：字符串/数字/布尔/null 直接序列化；
 *  - **对象**：键按 **UTF-16 码元序**排序（注意不是码点序——U+10000 之后的字符
 *    以代理对形式比较，JS 默认 sort 用的正是码元序，故直接 sort() 正确）；
 *  - **数组**：保持元素顺序（数组有序，不排序）；
 *  - **字符串转义**：与 `JSON.stringify` 一致（控制字符 / `"` / `\` / `\b\f\n\r\t` /
 *    `\u00xx`）；
 *  - **数字**：ECMAScript `Number::toString`（`JSON.stringify` 对 number 的输出即它，
 *    含 `-0 → "0"` 与指数形式判定）；**NaN/Infinity 不是合法 JSON，抛错**（fail-closed，
 *    静默转 null 会让哈希覆盖不了真实值）；
 *  - **undefined / 函数 / Symbol**：不是合法 JSON，抛错（对象字段里的 undefined 按
 *    JSON.stringify 语义跳过——与 RFC 8785 的「JSON 值域」一致）。
 */

/** JCS 抛错：输入不是可规范化的 JSON 值。 */
export class JcsError extends Error {
  /** @param message 原因说明。 */
  public constructor(message: string) {
    super(message);
    this.name = 'JcsError';
  }
}

/** 控制字符与必转义字符的转义表（与 JSON.stringify 语义一致）。 */
const ESCAPES: Record<string, string> = {
  '"': '\\"',
  '\\': '\\\\',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
};

/** 序列化字符串（JCS 转义口径）。 */
function serializeString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const esc = ESCAPES[ch];
    if (esc !== undefined) {
      out += esc;
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20) {
      out += `\\u${code.toString(16).padStart(4, '0')}`;
      continue;
    }
    out += ch;
  }
  return `${out}"`;
}

/** 序列化数字（ECMAScript Number::toString；非法值 fail-closed）。 */
function serializeNumber(value: number): string {
  if (Number.isNaN(value) || !Number.isFinite(value)) {
    throw new JcsError(`数字 ${String(value)} 不是合法 JSON（NaN/Infinity），拒绝静默改写`);
  }
  return JSON.stringify(value);
}

/** 递归序列化。 */
function serialize(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return serializeString(value);
    case 'number':
      return serializeNumber(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((v) => serialize(v)).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const item = record[key];
        if (item === undefined) continue; // JSON 值域：undefined 字段跳过
        parts.push(`${serializeString(key)}:${serialize(item)}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      throw new JcsError(`类型 ${typeof value} 不是合法 JSON 值`);
  }
}

/**
 * RFC 8785 JCS 规范化：任意 JSON 值 → 规范化字节（UTF-8）。
 * @param value 待规范化的 JSON 值。
 * @returns 规范化字符串（调用方以 UTF-8 编码取字节）。
 * @throws JcsError 输入含非法 JSON 值（NaN / Infinity / 函数 / Symbol 顶层字段）。
 */
export function jcs(value: unknown): string {
  return serialize(value);
}
