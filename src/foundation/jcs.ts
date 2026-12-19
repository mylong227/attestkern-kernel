import { JcsError } from './jcs/jcsError.ts';
export { JcsError } from './jcs/jcsError.ts';

/**
 * RFC 8785 JCS 规范化（纯静态领域类：规范化口径全仓唯一实现）。
 *
 * foundation 归属（阶段3步骤3.2）：零依赖纯算法（唯一依赖 JcsError 同属 foundation），
 * 不碰 I/O / env / 时钟 / 业务实现。任何层均可依赖 foundation，core 因纯算法依赖本类
 * 不再反向穿透 receipts。原 `src/kernel/receipts/jcs.ts` 保留薄 facade 维持公开 API，
 * 声明周期内逐步退役（阶段5），不新建别名。
 */
export class Jcs {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 嵌套深度上限（M29，2026-11-07 补齐，口径取自审计域历史实现）：哈希**外部**输入
   * （转录 / 第三方 JSON）时防递归炸栈与防环——超过即抛 `JcsError`（fail-closed），
   * 绝不静默截断（截断会让哈希覆盖不到真实值）。内核回执载荷是扁平结构，不受影响。
   */
  public static readonly MAX_DEPTH = 64;

  private static readonly ESCAPES: Record<string, string> = {
    '"': '\\"',
    '\\': '\\\\',
    '\b': '\\b',
    '\f': '\\f',
    '\n': '\\n',
    '\r': '\\r',
    '\t': '\\t',
  };

  /** 序列化字符串（JCS 转义口径）。 */
  private static serializeString(value: string): string {
    let out = '"';
    for (const ch of value) {
      const esc = Jcs.ESCAPES[ch];
      if (esc !== undefined) {
        out += esc;
        continue;
      }
      const code = ch.codePointAt(0)!;
      if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      // 孤立代理项（lone surrogate）：for...of 按码点迭代，合法代理对已合成 > 0xFFFF 的码点；
      // 因此落在 D800–DFFF 的码点一定是孤立项。裸写会产出非法 UTF-8（Node 编码器替换为
      // U+FFFD，哈希与合规实现不一致）。JSON.stringify 自 ES2019 起同样转义为 \uXXXX。
      if (code >= 0xd800 && code <= 0xdfff) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      out += ch;
    }
    return `${out}"`;
  }

  /** 序列化数字（ECMAScript Number::toString；非法值 fail-closed）。 */
  private static serializeNumber(value: number): string {
    if (Number.isNaN(value) || !Number.isFinite(value)) {
      throw new JcsError(`数字 ${String(value)} 不是合法 JSON（NaN/Infinity），拒绝静默改写`);
    }
    return JSON.stringify(value);
  }

  /** 递归序列化。
   *
   * @param value 待序列化的值。
   * @param depth 当前嵌套深度（根为 0；仅内部递归使用）。
   * @returns 规范化 JSON 片段。
   * @throws JcsError 超过 {@link Jcs.MAX_DEPTH}（M29，2026-11-07 补齐：审计域外部输入
   * （转录 JSON）哈希需要防递归炸栈的 fail-closed 护栏——回执载荷是内核受控的扁平结构，
   * 该护栏对既有 receipts 消费方零行为变更；对哈希**外部**输入的消费方（AttestKernel 审计链，
   * 自 alpha.13 起改用本类作单一真源）则是必要护栏）。
   */
  private static serializeValue(value: unknown, depth = 0): string {
    if (depth > Jcs.MAX_DEPTH) {
      throw new JcsError(`JSON 嵌套超过 ${String(Jcs.MAX_DEPTH)} 层，拒绝序列化（防环 / 防炸栈）`);
    }
    if (value === null) return 'null';
    switch (typeof value) {
      case 'boolean':
        return value ? 'true' : 'false';
      case 'string':
        return Jcs.serializeString(value);
      case 'number':
        return Jcs.serializeNumber(value);
      case 'object': {
        if (Array.isArray(value)) {
          return `[${value
            .map((v) => Jcs.serializeValue(v, depth + 1))
            .join(',')}]`;
        }
        // 只接受纯 JSON 对象：Date/Map/类实例会被 JSON 语义静默变成 `{}`，
        // 那等于让哈希覆盖一个空对象（JCS-1，2026-11-06）。RFC 8785 的输入域是 I-JSON。
        const proto = Object.getPrototypeOf(value) as object | null;
        if (proto !== null && proto !== Object.prototype) {
          throw new JcsError(
            `对象原型 ${String(proto.constructor?.name ?? 'unknown')} 不是纯 JSON 对象（Date/Map/类实例须先显式转成 plain object）`,
          );
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record).sort();
        const parts: string[] = [];
        for (const key of keys) {
          const item = record[key];
          if (item === undefined) continue; // JSON 值域：undefined 字段跳过
          parts.push(`${Jcs.serializeString(key)}:${Jcs.serializeValue(item, depth + 1)}`);
        }
        return `{${parts.join(',')}}`;
      }
      default:
        throw new JcsError(`类型 ${String(typeof value)} 不是合法 JSON 值`);
    }
  }

  /**
   * RFC 8785 JCS 规范化：任意 JSON 值 → 规范化字节（UTF-8）。
   * @param value 待规范化的 JSON 值。
   * @returns 规范化字符串（调用方以 UTF-8 编码取字节）。
   * @throws JcsError 输入含非法 JSON 值（NaN / Infinity / 函数 / Symbol 顶层字段）。
   */
  public static serialize(value: unknown): string {
    return Jcs.serializeValue(value);
  }
}
