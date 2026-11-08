/**
 * 最小 DER/BER 读取器（**只接受定长编码**）：把令牌字节读成带标签/子节点的树。
 *
 * 覆盖范围（RFC 3161 TimeStampResp / CMS SignedData / TSTInfo 所需的最小集）：
 *  - 单字节标签（tag number < 31）；高标签号形态直接拒绝（本协议用不到，拒绝比猜测安全）；
 *  - 定长：短式 + 1..4 字节长式；拒绝 0x80 不定长 BER 与 0xFF 保留字节；
 *  - 构造型位（0x20）为真时递归展开 content 为子节点，为假时 content 原样保留；
 *  - 嵌套深度上限 {@link DerElement.MAX_DEPTH}、节点数上限 {@link DerElement.MAX_NODES}
 *    ——1 MiB 内的深嵌套/宽展开不会打爆调用栈或耗尽 CPU。
 *
 * fail-closed：任何结构违例抛 {@link DerError}（带标签/偏移），由公开复核边界
 * 统一捕获成 `ANCHOR_MALFORMED`；本类不做语义判断（OID 含义、签名算法支持等）。
 */
import { DerError } from './derError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 跨递归共享的解析预算（可变计数器；一次解析调用内有效）。 */
interface DerParseBudget {
  nodes: number;
}

/** 单个元素的解析结果：元素本身 + 下一个元素的起始偏移。 */
interface DerParseResult {
  readonly element: DerElement;
  readonly next: number;
}

/** DER TLV 元素（不可变值对象；构造型元素的子节点在解析时一次性展开）。 */
export class DerElement {
  /** 嵌套深度上限（真实 CMS/TSTInfo 约 10~15 层，64 足够且能挡住递归炸弹）。 */
  public static readonly MAX_DEPTH = 64;

  /** 单次解析的节点数上限（1 MiB 内最坏情况的 CPU 上界）。 */
  public static readonly MAX_NODES = 8192;

  /**
   * @param tag 原始标签字节（含 class 与 constructed 位）。
   * @param constructed 构造型位（0x20）。
   * @param content content 原始字节（构造型元素为子元素拼接的字节）。
   * @param children 子元素（仅构造型元素非空）。
   * @param encoded 该元素的完整 DER 编码（含 tag/length/content；签名验证需要原始字节）。
   */
  private constructor(
    public readonly tag: number,
    public readonly constructed: boolean,
    public readonly content: Buffer,
    public readonly children: readonly DerElement[],
    public readonly encoded: Buffer,
  ) {}

  /**
   * 解析**恰好一个**元素并要求字节耗尽。
   * @param bytes 输入字节。
   * @param label 用于错误信息的结构名。
   * @returns 解析出的元素。
   * @throws DerError 截断/不定长/深度或节点超限/尾部多余字节时抛出。
   */
  public static parseSingle(bytes: Buffer, label = 'DER'): DerElement {
    const budget: DerParseBudget = { nodes: 0 };
    const result = DerElement.parseAt(bytes, 0, 0, budget);
    if (result.next !== bytes.length) {
      throw new DerError(
        KernelTexts.get('derElement.parseSingle.error.1', { arg0: String(label), arg1: String(bytes.length - result.next) }),
      );
    }
    return result.element;
  }

  /**
   * 解析一段连续的完整元素（用于 SET OF / SEQUENCE OF 的内容区）。
   * @param bytes 输入字节。
   * @param label 用于错误信息的结构名。
   * @returns 元素数组（至少一个）。
   * @throws DerError 任一元素畸形时抛出。
   */
  public static parseMany(bytes: Buffer, label = 'DER'): readonly DerElement[] {
    const budget: DerParseBudget = { nodes: 0 };
    const elements: DerElement[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      const result = DerElement.parseAt(bytes, offset, 0, budget);
      elements.push(result.element);
      offset = result.next;
    }
    if (elements.length === 0) {
      throw new DerError(KernelTexts.get('derElement.parseMany.error.1', { arg0: String(label) }));
    }
    return elements;
  }

  /**
   * 断言元素存在且 tag 精确匹配（fail-closed：缺失/错型都给可读原因）。
   * @param element 待检查元素（缺失时传 undefined）。
   * @param tag 期望的完整标签字节。
   * @param label 结构名（错误信息用）。
   * @returns 收窄后的元素。
   * @throws DerError 缺失或标签不符时抛出。
   */
  public static expect(element: DerElement | undefined, tag: number, label: string): DerElement {
    if (element === undefined) {
      throw new DerError(KernelTexts.get('derElement.expect.error.1', { arg0: String(label) }));
    }
    if (element.tag !== tag) {
      throw new DerError(
        KernelTexts.get('derElement.expect.error.2', { arg0: String(label), arg1: String(tag.toString(16).padStart(2, '0')), arg2: String(element.tag
          .toString(16)
          .padStart(2, '0')) }),
      );
    }
    return element;
  }

  /**
   * 是否为 context-specific `[n]`（兼容显式构造 0xA0|n 与隐式原始 0x80|n）。
   * @param tagNumber context 编号（0..30）。
   * @returns 命中返回 true。
   */
  public isContext(tagNumber: number): boolean {
    return (this.tag & 0xc0) === 0x80 && (this.tag & 0x1f) === tagNumber;
  }

  /**
   * 读取 INTEGER（非负、至多 6 字节——version/status/serial 的用途足够）。
   * @returns 数值。
   * @throws DerError 非 INTEGER、负值或超长时抛出。
   */
  public integer(): number {
    if (this.tag !== 0x02) throw new DerError(KernelTexts.get('derElement.integer.error.1'));
    if (this.constructed) throw new DerError(KernelTexts.get('derElement.integer.error.2'));
    if (this.content.length === 0) throw new DerError(KernelTexts.get('derElement.integer.error.3'));
    if (this.content.length > 6) throw new DerError(KernelTexts.get('derElement.integer.error.4'));
    if ((this.content[0]! & 0x80) !== 0) throw new DerError(KernelTexts.get('derElement.integer.error.5'));
    let value = 0;
    for (const byte of this.content) value = value * 256 + byte;
    return value;
  }

  /**
   * 读取 OBJECT IDENTIFIER 的点分文本。
   * @returns 形如 `1.2.840.113549.1.7.2` 的 OID。
   * @throws DerError 非 OID、空内容、截断或弧值溢出时抛出。
   */
  public oid(): string {
    if (this.tag !== 0x06) throw new DerError(KernelTexts.get('derElement.oid.error.1'));
    if (this.constructed) throw new DerError(KernelTexts.get('derElement.oid.error.2'));
    if (this.content.length === 0) throw new DerError(KernelTexts.get('derElement.oid.error.3'));
    const arcs: number[] = [];
    let value = 0;
    let pending = false;
    for (const byte of this.content) {
      if (value > Number.MAX_SAFE_INTEGER / 128) {
        throw new DerError(KernelTexts.get('derElement.oid.error.4'));
      }
      value = value * 128 + (byte & 0x7f);
      pending = (byte & 0x80) !== 0;
      if (!pending) {
        arcs.push(value);
        value = 0;
      }
    }
    if (pending) throw new DerError(KernelTexts.get('derElement.oid.error.5'));
    const firstArc = arcs[0]!;
    const first = firstArc < 40 ? 0 : firstArc < 80 ? 1 : 2;
    const second = firstArc - 40 * first;
    return [first, second, ...arcs.slice(1)].join('.');
  }

  /**
   * 读取原始 OCTET STRING（拒绝 BER 分片式构造编码）。
   * @returns 内容字节。
   * @throws DerError 非 OCTET STRING 或构造型编码时抛出。
   */
  public octetString(): Buffer {
    if (this.tag !== 0x04) throw new DerError(KernelTexts.get('derElement.octetString.error.1'));
    if (this.constructed) throw new DerError(KernelTexts.get('derElement.octetString.error.2'));
    return this.content;
  }

  /**
   * 读取 TIME（UTCTime 或 GeneralizedTime），统一返回 UTC GeneralizedTime 文本。
   *
   * CRL 的 thisUpdate/nextUpdate 常用 UTCTime（`YYMMDDHHMMSSZ`）；本方法把它规范成
   * `YYYYMMDDHHMMSSZ`，供上层复用同一套时刻解析。
   * @returns UTC GeneralizedTime 文本。
   * @throws DerError 非 TIME 或格式不符时抛出。
   */
  public time(): string {
    if (this.tag === 0x18) return this.generalizedTime();
    if (this.tag !== 0x17) throw new DerError(KernelTexts.get('derElement.time.error.1'));
    if (this.constructed) throw new DerError(KernelTexts.get('derElement.time.error.2'));
    const text = this.content.toString('latin1');
    const match = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/u.exec(text);
    if (match === null) {
      throw new DerError(KernelTexts.get('derElement.time.error.3', { arg0: String(text) }));
    }
    const year = Number(match[1]);
    const century = year >= 50 ? '19' : '20';
    return `${century}${match[1]}${match[2]}${match[3]}${match[4]}${match[5]}${match[6]}Z`;
  }

  /**
   * 读取 GeneralizedTime（只接受 RFC 3161 要求的 UTC 形态 `YYYYMMDDHHMMSS[.fff]Z`）。
   * @returns 原始文本（不改写；审计结论里的 `anchorGenTime` 即此值）。
   * @throws DerError 非 GeneralizedTime、非 UTC 或字段越界时抛出。
   */
  public generalizedTime(): string {
    if (this.tag !== 0x18) throw new DerError(KernelTexts.get('derElement.generalizedTime.error.1'));
    if (this.constructed) throw new DerError(KernelTexts.get('derElement.generalizedTime.error.2'));
    const text = this.content.toString('ascii');
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d{1,3})?Z$/.exec(text);
    if (match === null) {
      throw new DerError(KernelTexts.get('derElement.generalizedTime.error.3', { arg0: String(text) }));
    }
    const month = Number(match[2]!);
    const day = Number(match[3]!);
    const hour = Number(match[4]!);
    const minute = Number(match[5]!);
    const second = Number(match[6]!);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      throw new DerError(KernelTexts.get('derElement.generalizedTime.error.4', { arg0: String(text) }));
    }
    if (hour > 23 || minute > 59 || second > 59) {
      throw new DerError(KernelTexts.get('derElement.generalizedTime.error.5', { arg0: String(text) }));
    }
    return text;
  }

  /**
   * 解析单个元素（内部递归入口）。
   * @param bytes 输入字节。
   * @param offset 起始偏移。
   * @param depth 当前深度。
   * @param budget 共享节点预算。
   * @returns 元素 + 下一个偏移。
   */
  private static parseAt(
    bytes: Buffer,
    offset: number,
    depth: number,
    budget: DerParseBudget,
  ): DerParseResult {
    if (depth > DerElement.MAX_DEPTH) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.1', { arg0: String(DerElement.MAX_DEPTH) }));
    }
    if (offset >= bytes.length) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.2'));
    }
    budget.nodes += 1;
    if (budget.nodes > DerElement.MAX_NODES) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.3', { arg0: String(DerElement.MAX_NODES) }));
    }
    const tag = bytes[offset]!;
    if ((tag & 0x1f) === 0x1f) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.4'));
    }
    const constructed = (tag & 0x20) !== 0;
    if (offset + 1 >= bytes.length) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.5'));
    }
    const lengthByte = bytes[offset + 1]!;
    let length: number;
    let headerEnd: number;
    if (lengthByte < 0x80) {
      length = lengthByte;
      headerEnd = offset + 2;
    } else if (lengthByte === 0x80) {
      throw new DerError(KernelTexts.get('derElement.parseAt.error.6'));
    } else {
      const count = lengthByte & 0x7f;
      if (count > 4) throw new DerError(KernelTexts.get('derElement.parseAt.error.7', { arg0: String(count) }));
      headerEnd = offset + 2 + count;
      if (headerEnd > bytes.length) {
        throw new DerError(KernelTexts.get('derElement.parseAt.error.8'));
      }
      let value = 0;
      for (let index = 0; index < count; index += 1) {
        value = value * 256 + bytes[offset + 2 + index]!;
      }
      length = value;
    }
    const contentEnd = headerEnd + length;
    if (contentEnd > bytes.length) {
      throw new DerError(
        KernelTexts.get('derElement.parseAt.error.9', { arg0: String(length), arg1: String(bytes.length - headerEnd) }),
      );
    }
    const content = bytes.subarray(headerEnd, contentEnd);
    const children: DerElement[] = [];
    if (constructed) {
      let cursor = 0;
      while (cursor < content.length) {
        const child = DerElement.parseAt(content, cursor, depth + 1, budget);
        children.push(child.element);
        cursor = child.next;
      }
    }
    return { element: new DerElement(tag, constructed, content, children, bytes.subarray(offset, contentEnd)), next: contentEnd };
  }
}
