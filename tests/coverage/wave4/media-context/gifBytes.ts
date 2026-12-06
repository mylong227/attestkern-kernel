/**
 * 最小合法 GIF 字节构造器（仅测试用，不依赖任何图像库）。
 *
 * 为什么自己构造：补测需要覆盖「单帧 / 多帧 / 隔行 / 局部调色板 / 处置方式 / 损坏块」等
 * 结构分支，而现成夹具只有一张 1×1 图。构造器把 GIF 的块语法集中在一处，测试只描述
 * 「要哪种结构」，不重复拼字节。
 *
 * LZW 编码采用**字面码**（不压缩）：每个像素写一个调色板索引码，码表随解码器同一规则增长。
 * 这样任意小图都能在几行内生成合法码流，解码结果可逐像素断言。
 */

/** 调色板颜色（RGB 三元组）。 */
export type GifColor = readonly [number, number, number];

/** 头部选项。 */
export interface GifHeaderOptions {
  readonly width: number;
  readonly height: number;
  /** 全局调色板；缺省 = 无全局表（帧必须自带局部表）。 */
  readonly globalColors?: readonly GifColor[] | undefined;
  /** 覆盖 packed 字段（用于构造损坏 / 非常规头部）。 */
  readonly packedOverride?: number | undefined;
}

/** 图像块选项。 */
export interface GifImageOptions {
  readonly width: number;
  readonly height: number;
  /** 图像块内的调色板索引（按存储顺序，含隔行乱序）。 */
  readonly indices: readonly number[];
  /** LZW 最小码长（缺省 2）。 */
  readonly minCodeSize?: number | undefined;
  readonly left?: number | undefined;
  readonly top?: number | undefined;
  readonly interlaced?: boolean | undefined;
  /** 局部调色板。 */
  readonly localColors?: readonly GifColor[] | undefined;
  /** 覆盖 LZW 压缩数据（构造截断 / 非法码流）。 */
  readonly data?: Buffer | undefined;
}

/** 图形控制扩展选项。 */
export interface GifControlOptions {
  readonly delayCs?: number | undefined;
  readonly disposal?: number | undefined;
  readonly transparentIndex?: number | undefined;
  /** 覆盖 packed 字段（用于构造 disposal > 3 等）。 */
  readonly packedOverride?: number | undefined;
  /** 覆盖声明的块长度（用于构造过短块）。 */
  readonly sizeOverride?: number | undefined;
}

/** 位写入器（LSB 优先，GIF 的码流顺序）。 */
export class GifBitWriter {
  private readonly bits: number[] = [];

  /** 写入 width 位（低位在前）。 */
  public write(value: number, width: number): void {
    for (let offset = 0; offset < width; offset += 1) {
      this.bits.push((value >> offset) & 0x01);
    }
  }

  /** 补零到整字节并输出。 */
  public toBuffer(): Buffer {
    while (this.bits.length % 8 !== 0) {
      this.bits.push(0);
    }
    const bytes = new Array<number>(this.bits.length / 8).fill(0);
    for (let index = 0; index < this.bits.length; index += 1) {
      if (this.bits[index] === 1) {
        bytes[Math.floor(index / 8)] = (bytes[Math.floor(index / 8)] ?? 0) | (1 << (index % 8));
      }
    }
    return Buffer.from(bytes);
  }
}

/**
 * 字面码 LZW 编码器：每个像素写一个索引码，码长按 GIF 约定增长（新增表项后跨边界 +1）。
 * 不生成 KwKwK 码——那是解码器特例，由测试直接拼码流覆盖。
 */
export class GifLiteralEncoder {
  private readonly minCodeSize: number;

  public constructor(minCodeSize: number) {
    this.minCodeSize = minCodeSize;
  }

  /** 把索引序列编码成 LZW 码流（含起始清空码与结束码）。 */
  public encode(indices: readonly number[]): Buffer {
    const clearCode = 1 << this.minCodeSize;
    const endCode = clearCode + 1;
    const writer = new GifBitWriter();
    let codeSize = this.minCodeSize + 1;
    let nextCode = endCode + 1;
    let previous = -1;
    writer.write(clearCode, codeSize);
    for (const index of indices) {
      writer.write(index, codeSize);
      if (previous >= 0 && nextCode < 4096) {
        nextCode += 1;
        if (nextCode === 1 << codeSize && codeSize < 12) {
          codeSize += 1;
        }
      }
      previous = index;
    }
    writer.write(endCode, codeSize);
    return writer.toBuffer();
  }

  /** 按给定码值序列编码（覆盖清空码 / KwKwK / 非法码等特例）。 */
  public static encodeCodes(_minCodeSize: number, codes: readonly { readonly value: number; readonly width: number }[]): Buffer {
    const writer = new GifBitWriter();
    for (const code of codes) {
      writer.write(code.value, code.width);
    }
    return writer.toBuffer();
  }
}

/** 把字节块切成 GIF 子块（长度字节 + 内容，末尾 0x00 终止）。 */
const subBlocksOf = (data: Buffer): Buffer => {
  const parts: Buffer[] = [];
  for (let offset = 0; offset < data.length; offset += 255) {
    const chunk = data.subarray(offset, Math.min(offset + 255, data.length));
    parts.push(Buffer.from([chunk.length]), Buffer.from(chunk));
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
};

/** 写 16 位小端。 */
const uint16le = (value: number): Buffer => Buffer.from([value & 0xff, (value >> 8) & 0xff]);

/** 调色板字节（每色 3 字节，不足部分补零到 2^(sizeCode+1) 项）。 */
const colorTableOf = (colors: readonly GifColor[]): { readonly bytes: Buffer; readonly sizeCode: number } => {
  let sizeCode = 0;
  while (2 << sizeCode < Math.max(2, colors.length)) {
    sizeCode += 1;
  }
  const count = 2 << sizeCode;
  const bytes = Buffer.alloc(count * 3);
  for (let index = 0; index < colors.length; index += 1) {
    const color = colors[index] ?? [0, 0, 0];
    bytes[index * 3] = color[0];
    bytes[index * 3 + 1] = color[1];
    bytes[index * 3 + 2] = color[2];
  }
  return { bytes, sizeCode };
};

/** 可链式追加块的 GIF 字节构造器。 */
export class GifBytesBuilder {
  private readonly parts: Buffer[] = [];

  private constructor(initial: readonly Buffer[]) {
    this.parts.push(...initial);
  }

  /**
   * 新建 GIF（文件头 + 逻辑屏 + 可选全局调色板）。
   * @param options 头部选项。
   * @returns 构造器（后续追加块）。
   */
  public static create(options: GifHeaderOptions): GifBytesBuilder {
    const header = Buffer.from('GIF89a', 'ascii');
    const screen = Buffer.concat([uint16le(options.width), uint16le(options.height)]);
    const table =
      options.globalColors === undefined ? undefined : colorTableOf(options.globalColors);
    const packed =
      options.packedOverride ??
      (table === undefined ? 0x00 : 0x80 | 0x70 | table.sizeCode);
    const trailerOptions = Buffer.from([packed, 0x00, 0x00]);
    const tableBytes = table === undefined ? [] : [table.bytes];
    return new GifBytesBuilder([header, screen, trailerOptions, ...tableBytes]);
  }

  /** 追加图形控制扩展（0x21 0xF9）。 */
  public control(options: GifControlOptions = {}): GifBytesBuilder {
    const size = options.sizeOverride ?? 4;
    const packed =
      options.packedOverride ??
      (((options.disposal ?? 0) & 0x07) << 2) |
        (options.transparentIndex === undefined ? 0 : 0x01);
    const delay = options.delayCs ?? 10;
    const body = Buffer.from([
      0x21,
      0xf9,
      size,
      packed,
      delay & 0xff,
      (delay >> 8) & 0xff,
      options.transparentIndex ?? 0,
      0x00,
    ]);
    this.parts.push(body);
    return this;
  }

  /** 追加应用扩展（循环次数藏在其子块里）。 */
  public application(identifier: string, payload: readonly number[] = []): GifBytesBuilder {
    const id = Buffer.from(identifier, 'ascii');
    this.parts.push(
      Buffer.from([0x21, 0xff, id.length]),
      id,
      subBlocksOf(Buffer.from(payload)),
    );
    return this;
  }

  /** 追加注释扩展（走「跳过子块」路径）。 */
  public comment(text: string): GifBytesBuilder {
    this.parts.push(Buffer.from([0x21, 0xfe]), subBlocksOf(Buffer.from(text, 'ascii')));
    return this;
  }

  /** 追加图像描述符 + 图像数据。 */
  public image(options: GifImageOptions): GifBytesBuilder {
    const table =
      options.localColors === undefined ? undefined : colorTableOf(options.localColors);
    const packed =
      (table === undefined ? 0x00 : 0x80 | table.sizeCode) |
      (options.interlaced === true ? 0x40 : 0x00);
    const minCodeSize = options.minCodeSize ?? 2;
    const data = options.data ?? new GifLiteralEncoder(minCodeSize).encode(options.indices);
    const header = Buffer.concat([
      Buffer.from([0x2c]),
      uint16le(options.left ?? 0),
      uint16le(options.top ?? 0),
      uint16le(options.width),
      uint16le(options.height),
      Buffer.from([packed]),
    ]);
    const tableBytes = table === undefined ? [] : [table.bytes];
    this.parts.push(
      header,
      ...tableBytes,
      Buffer.from([minCodeSize]),
      subBlocksOf(data),
    );
    return this;
  }

  /** 追加文件结束标记。 */
  public trailer(): GifBytesBuilder {
    this.parts.push(Buffer.from([0x3b]));
    return this;
  }

  /** 直接追加原始字节（构造损坏块）。 */
  public raw(bytes: Buffer): GifBytesBuilder {
    this.parts.push(bytes);
    return this;
  }

  /** 拼出最终字节。 */
  public toBuffer(): Buffer {
    return Buffer.concat(this.parts);
  }
}

/** 四个便于断言的调色板颜色：红 / 绿 / 蓝 / 白。 */
export const PALETTE: readonly GifColor[] = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 255],
];

/** 取某像素的 RGBA。 */
export const pixelAt = (
  rgba: Uint8Array,
  width: number,
  x: number,
  y: number,
): readonly number[] => {
  const offset = (y * width + x) * 4;
  return [rgba[offset] ?? -1, rgba[offset + 1] ?? -1, rgba[offset + 2] ?? -1, rgba[offset + 3] ?? -1];
};
