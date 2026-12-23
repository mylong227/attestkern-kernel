/**
 * 磁盘缓存嵌入适配器（DiskCachedEmbeddingAdapter）——给任意 {@link EmbeddingPort} 加一层
 * **按文本粒度**的持久向量缓存，使语义索引可以**跨进程复用**已编码的向量。
 *
 * ## 为什么必须有它（这是语义路的真实成本结构）
 *
 * `SemanticIndexCache` 的缓存是**进程内**的（`Map<string, Promise<SemanticIndex|null>>`）：
 * 进程一退，全部向量随之消失。而真实 ONNX 编码是本仓最贵的单项成本——本仓语料
 * （数百文件 / 上万符号）单次索引要编码上万条文本，冷启动在分钟级。
 * 于是「语义路开不开」在很多场景下实际取决于「你愿不愿意每次重启都重付一遍编码成本」，
 * 而不是取决于它有没有增益。**落盘把这一项从「每次进程生命周期付一遍」变成「每条文本付一次」。**
 *
 * ## 为什么缓存键落在文本粒度，而不是「整个索引一把」
 *
 * 索引内容随旋钮而变（`chunkRecall` / `fullFileDoc` / `docMode`）：
 * 换 `docMode` 会改变**文件文档**文本，但**符号文档**（上万条，占绝对多数）逐字不变。
 * 若按「索引整体」缓存，换一个旋钮就要重编码全部——这正是评测侧
 * （`evals/lib/embedding-cache.mjs`）当初做文本粒度缓存的原因（否则多假说对照在时间上不可行）。
 * 生产同理：旋钮一调就全量重编码是**结构上不可接受**的。故本适配器按
 * `模型 + 维度 + 角色 + 归一化 + 文本哈希` 缓存单个向量。
 *
 * ## 键里为什么必须有模型身份（否则是静默错答案）
 *
 * 换模型（如 minilm-384 → e5-large-1024）时向量空间完全不同。若键不含模型，
 * 旧向量会被当成新模型的向量返回——**不报错、维度可能还对得上**，得到的是看似正常的错误排序。
 * 故键含 `modelId`（端口未暴露时回落 `unknown:<dim>`）与 `dim`，二者任一变化即整体不命中。
 *
 * ## 落盘时机（不是「每次 embed 都写」）
 *
 * 高写入放大会把一次评测变成磁盘风暴。这里的纪律是：
 *  - 只有 **document** 角色的向量才使缓存变脏（`query` 文本每次都不同，落盘它们纯是浪费）；
 *  - 脏条目累计到 `flushThreshold` 才落盘一次，且**索引建完那一刻必然会到阈值之上**；
 *  - `flush()` 公开给装配层在关停时显式调用（`dispose()` 可挂到容器生命周期）。
 *
 * ## fail-closed 的边界（必须说清，防止被读成「缓存坏了就崩」）
 *
 * 缓存**只是加速层，不是正确性层**：读写失败一律降级为「照常调用内层端口」，
 * 绝不因为缓存不可写而让嵌入失败（那会把一个性能优化变成功能故障）。
 * 唯一例外是**首次构造时**目录不可建——那时只记一条 warn 并转为纯内存模式。
 *
 * @maturity L2 — 结构同构（键值缓存 → 二进制向量表，与 `evals/lib/embedding-cache.mjs` 同一算法，
 *   该实现已在语义评测里长期使用）；且本类有本地单测覆盖命中/未命中/维度不匹配/不可写降级。
 * @maturityEvidence tests/unit/diskCachedEmbedding.test.ts
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Embedding } from '../../../contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../contracts/ports/model/embedding/embeddingPort.ts';
import type { EmbedOptions } from '../../../contracts/ports/model/embedding/embedOptions.ts';
import type { EmbeddingPreloadOutcome } from '../../../contracts/ports/model/embedding/embeddingPreloadOutcome.ts';
import { AtomicFileWriter } from '../../util/api/fileAccess.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import type { DiskCachedEmbeddingOptions } from "./diskCachedEmbeddingAdapter/diskCachedEmbeddingOptions.ts";
export type { DiskCachedEmbeddingOptions } from "./diskCachedEmbeddingAdapter/diskCachedEmbeddingOptions.ts";
export type { DiskCachedEmbeddingStats } from "./diskCachedEmbeddingAdapter/diskCachedEmbeddingStats.ts";

import type { DiskCachedEmbeddingStats } from "./diskCachedEmbeddingAdapter/diskCachedEmbeddingStats.ts";

import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * 磁盘缓存嵌入适配器：包装任意 {@link EmbeddingPort}，按文本粒度持久化向量。
 */
export class DiskCachedEmbeddingAdapter implements EmbeddingPort {
  /** 内存镜像字节预算缺省值（256 MiB，与 `CorpusIndexCache.maxBytes` 同口径）。 */
  public static readonly DEFAULT_MAX_MEMORY_BYTES = 256 * 1024 * 1024;

  /** 缓存格式标记（`<prefix>.f32` 首行）：无标记的旧文件按「无摘要」格式只做行数校验。 */
  private static readonly CACHE_MAGIC = 'AKEMB1';

  /** 当前缓存格式版本。 */
  private static readonly CACHE_VERSION = 1;

  /** 摘要头形状（声明式：结构不符即整体拒用该缓存）。 */
  private static readonly headerShape = Shape.objectOf({
    version: Shape.literal(1),
    dim: Shape.isNonNegativeInt,
    count: Shape.isNonNegativeInt,
    keysSha256: Shape.matching(/^[0-9a-f]{64}$/u),
    payloadBytes: Shape.isNonNegativeInt,
  });

  /** 输出向量维度（透传内层，用于缓存文件的行布局与维度校验）。 */
  public readonly dim: number;
  /** 内层真实嵌入端口。 */
  private readonly inner: EmbeddingPort;
  /** 缓存文件键路径（`<prefix>.keys`）；纯内存模式为 undefined。 */
  private readonly keysPath: string | undefined;
  /** 缓存文件向量路径（`<prefix>.f32`）；纯内存模式为 undefined。 */
  private readonly vectorsPath: string | undefined;
  /** 单次调用内层的批大小。 */
  private readonly batchSize: number;
  /** 自动落盘的脏条目阈值。 */
  private readonly flushThreshold: number;
  /** 内存镜像行数上限（由 `maxMemoryBytes` 换算；正无穷 = 显式关闭保留窗）。 */
  private readonly maxMemoryRows: number;

  /** 已缓存文本的键（与 `data` 的行一一对应）。 */
  private readonly keys: string[] = [];
  /** 键 → 行号（O(1) 命中判定）。 */
  private readonly index = new Map<string, number>();
  /** 已用行数（≤ `data.length / dim`）。 */
  private count = 0;
  /** 倍增缓冲：避免逐条拼接造成 O(n²) 拷贝。 */
  private data = new Float32Array(0);
  /** 自上次落盘以来的脏条目数。 */
  private pending = 0;
  /** 命中缓存的条数（观测用）。 */
  private hits = 0;
  /** 未命中、回源编码的条数（观测用）。 */
  private misses = 0;

  /**
   * @param options 内层端口、缓存位置与批量/落盘策略。
   */
  public constructor(options: DiskCachedEmbeddingOptions) {
    this.inner = options.inner;
    this.dim = options.inner.dim;
    this.batchSize = Math.max(1, Math.floor(options.batchSize ?? 64));
    this.flushThreshold = Math.max(1, Math.floor(options.flushThreshold ?? 512));
    const budgetBytes = options.maxMemoryBytes ?? DiskCachedEmbeddingAdapter.DEFAULT_MAX_MEMORY_BYTES;
    this.maxMemoryRows =
      Number.isFinite(budgetBytes) && budgetBytes > 0
        ? Math.max(1, Math.floor(budgetBytes / (this.dim * 4)))
        : Number.POSITIVE_INFINITY;
    if (options.cacheDir === undefined || options.cacheDir.trim() === '') {
      this.keysPath = undefined;
      this.vectorsPath = undefined;
      return;
    }
    const prefix = `${options.cacheDir}/${options.cacheName ?? 'embedding'}`;
    this.keysPath = `${prefix}.keys`;
    this.vectorsPath = `${prefix}.f32`;
    this.load();
    // M92 二轮 P2-3：load 是全量读盘——旧缓存文件可远超预算（alpha.24 前 flush 无上限），
    // 预算只在 append 路径生效会让重启加载即超预算。构造尾部立即收进保留窗
    //（flush 是 no-op：刚 load 完 pending=0，磁盘全量不受影响）。
    this.compactIfNeeded();
  }

  /** 解析出的模型身份（键的组成部分，键不含它会导致跨模型静默错答案）。 */
  private get modelId(): string {
    // 内层适配器普遍暴露 `modelId`（诊断用）。端口契约没有该字段，故用结构收窄而非改端口。
    const withId = this.inner as { readonly modelId?: unknown };
    const id = withId.modelId;
    return typeof id === 'string' && id !== '' ? id : `unknown-${String(this.dim)}`;
  }

  /**
   * 从磁盘加载既有缓存；文件不存在或**格式/一致性校验失败**即空起步（不抛错）。
   *
   * 2026-12-12 CR5 P2（R5-p23-6）：旧实现先写 keys 再写 f32（两次非原子写），撕裂/并发会留下
   * 「keys 与向量行序不一致」的缓存；读取侧只取 `min(rows)` 前若干行 ⇒ 静默把 A 文本的向量
   * 当成 B 文本的向量（比冷启动更贵：不报错的错答案）。现在：
   *  - 写入是「唯一临时文件 + rename」（keys 用共享写入器、f32 带摘要头单文件原子写）；
   *  - 读取校验**行数 + keys 摘要 + 字节数**，任一不符**整体拒用**（fail-closed 冷启动）。
   * 无摘要头的旧格式只接受「行数严格相等」的文件，否则同样拒用。
   * @returns 无返回值。
   */
  private load(): void {
    // 仅构造器在 cacheDir 非空时调用，故两路径必已赋值（纯内存模式不会走到这里）。
    const keysPath = this.keysPath!;
    const vectorsPath = this.vectorsPath!;
    try {
      if (!existsSync(keysPath) || !existsSync(vectorsPath)) {
        return;
      }
      const keysText = readFileSync(keysPath, 'utf8');
      const loaded = keysText.split('\n').filter((line) => line !== '');
      const decoded = DiskCachedEmbeddingAdapter.decodeVectors(
        keysText,
        loaded,
        readFileSync(vectorsPath),
        this.dim,
      );
      this.data = new Float32Array(decoded.count * this.dim);
      for (let i = 0; i < decoded.count * this.dim; i++) {
        this.data[i] = decoded.payload.readFloatLE(i * 4);
      }
      this.keys.length = 0;
      this.index.clear();
      for (let i = 0; i < decoded.count; i++) {
        const key = loaded[i];
        // `decoded.count` 已校验等于 `loaded.length`，下标必命中；`continue` 只为类型收口。
        /* v8 ignore next 3 */
        if (key === undefined) {
          continue;
        }
        this.index.set(key, i);
        this.keys.push(key);
      }
      this.count = decoded.count;
    } catch (error) {
      // fail-closed：错位复用向量比冷启动代价更高（静默错答案）；丢弃整份缓存。
      log.warn('diskCachedEmbedding.cacheRejected（行数/摘要不符或不可读，按空缓存起步）', {
        keysPath,
        error: ErrorMessage.of(error),
      });
      this.resetCache();
    }
  }

  /** 清空内存镜像（缓存被拒用或加载失败时回到空缓存）。
   * @returns 无返回值。
   */
  private resetCache(): void {
    this.keys.length = 0;
    this.index.clear();
    this.data = new Float32Array(0);
    this.count = 0;
  }

  /**
   * 校验并解出向量载荷（行数 + keys 摘要 + 字节数）。
   * @param keysText keys 文件原文（摘要口径与写入一致）。
   * @param keys 解析出的键（按行序）。
   * @param raw vectors 文件原始字节。
   * @param dim 当前向量维度。
   * @returns 载荷缓冲与可用行数。
   * @throws Error 任一校验不符（调用方按 fail-closed 拒用整份缓存）。
   */
  private static decodeVectors(
    keysText: string,
    keys: readonly string[],
    raw: Buffer,
    dim: number,
  ): { readonly payload: Buffer; readonly count: number } {
    const rowBytes = dim * 4;
    const magic = Buffer.from(`${DiskCachedEmbeddingAdapter.CACHE_MAGIC}\n`, 'utf8');
    if (raw.byteLength >= magic.length && raw.subarray(0, magic.length).equals(magic)) {
      const headerEnd = raw.indexOf(0x0a, magic.length);
      if (headerEnd < 0) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '向量缓存头缺少终止符');
      }
      const parsed: unknown = JSON.parse(raw.subarray(magic.length, headerEnd).toString('utf8'));
      if (!DiskCachedEmbeddingAdapter.headerShape(parsed)) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '向量缓存头形状非法');
      }
      const payload = raw.subarray(headerEnd + 1);
      const digest = createHash('sha256').update(keysText, 'utf8').digest('hex');
      if (parsed.version !== DiskCachedEmbeddingAdapter.CACHE_VERSION || parsed.dim !== dim) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT,
          `向量缓存头不匹配（version=${String(parsed.version)}, dim=${String(parsed.dim)}，期望 dim=${String(dim)}）`,
        );
      }
      if (keys.length !== parsed.count) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, `向量缓存 keys/rows 不一致（keys=${String(keys.length)}，header=${String(parsed.count)}）`);
      }
      if (payload.byteLength !== parsed.payloadBytes || payload.byteLength !== parsed.count * rowBytes) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT,
          `向量缓存载荷大小不匹配（payload=${String(payload.byteLength)}, header=${String(parsed.payloadBytes)}）`,
        );
      }
      if (parsed.keysSha256 !== digest) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '向量缓存 keys 摘要不符（与向量行序不一致）');
      }
      return { payload, count: parsed.count };
    }
    // 旧格式（无摘要头）：只能做「行数严格相等」的弱校验；不一致一律拒用（不再截取 min 行）。
    if (raw.byteLength % rowBytes !== 0) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, `旧版向量缓存字节数 ${String(raw.byteLength)} 不是行宽 ${String(rowBytes)} 的整数倍`);
    }
    const rows = raw.byteLength / rowBytes;
    if (rows !== keys.length) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, `旧版向量缓存 keys/rows 不一致（keys=${String(keys.length)}，rows=${String(rows)}）`);
    }
    return { payload: raw, count: rows };
  }

  /** 取第 i 个缓存向量（复制为普通数组，避免调用方改到内部缓冲）。
   * @param i 行号。
   * @returns 该行的向量。
   */
  private vectorAt(i: number): Embedding {
    const out: number[] = [];
    for (let k = 0; k < this.dim; k++) {
      // 行号来自 index（恒 < count），缓冲按 count 行布局，下标必落在缓冲内。
      /* v8 ignore next 1 */
      out.push(this.data[i * this.dim + k] ?? 0);
    }
    return out;
  }

  /** 确保缓冲至少能容纳 `need` 行（倍增扩容）。
   * @param need 目标行数。
   * @returns 无返回值。
   */
  private ensureCapacity(need: number): void {
    const capacity = this.data.length / this.dim;
    if (need <= capacity) {
      return;
    }
    let next = Math.max(capacity, 1024);
    while (next < need) {
      next *= 2;
    }
    const grown = new Float32Array(next * this.dim);
    grown.set(this.data.subarray(0, this.count * this.dim));
    this.data = grown;
  }

  /** 追加一条向量到内存缓存（预算超限先压缩保留窗）。
   * @param key 缓存键。
   * @param vector 向量（长度不足时补 0）。
   * @returns 无返回值。
   */
  private append(key: string, vector: Embedding): void {
    this.compactIfNeeded();
    this.ensureCapacity(this.count + 1);
    const base = this.count * this.dim;
    for (let i = 0; i < this.dim; i++) {
      this.data[base + i] = vector[i] ?? 0;
    }
    this.index.set(key, this.count);
    this.keys.push(key);
    this.count += 1;
  }

  /**
   * 内存镜像超预算即压缩保留窗（M90）：淘汰**最旧一半**，保留最新一半。
   *
   * 淘汰前先尽力落盘一次（未及落盘的向量尽量先到磁盘）；失败不阻断——缓存是加速层。
   * 磁盘文件在**下次 flush** 时随之重写为保留窗内容；被淘汰行此后回源重编码
   * （重启后的暖启动仍可用磁盘里尚未被重写的历史）。
   * @returns 无返回值。
   */
  private compactIfNeeded(): void {
    if (this.count + 1 <= this.maxMemoryRows) {
      return;
    }
    this.flush();
    const keep = Math.max(1, Math.floor(this.maxMemoryRows / 2));
    const drop = this.count - keep;
    if (drop <= 0) {
      return;
    }
    const retainedKeys = this.keys.slice(drop);
    this.data.copyWithin(0, drop * this.dim, this.count * this.dim);
    this.keys.length = 0;
    this.index.clear();
    for (let i = 0; i < retainedKeys.length; i++) {
      const key = retainedKeys[i];
      // 下标 < retainedKeys.length，必命中；`continue` 只为类型收口。
      /* v8 ignore next 3 */
      if (key === undefined) {
        continue;
      }
      this.index.set(key, i);
      this.keys.push(key);
    }
    this.count = retainedKeys.length;
    log.info('diskCachedEmbedding.compacted', {
      dropped: drop,
      retained: this.count,
      maxRows: this.maxMemoryRows,
    });
  }

  /**
   * 计算某文本在给定选项下的缓存键。
   * @param text 文本。
   * @param role 角色（document / query）。
   * @param normalize 是否 L2 归一化。
   * @returns 十六进制缓存键。
   */
  private keyOf(text: string, role: string, normalize: boolean): string {
    return createHash('sha1')
      .update(`${this.modelId}|${String(this.dim)}|${role}|${String(normalize)}|${text}`)
      .digest('hex');
  }

  /**
   * 批量嵌入：命中缓存直接返回，未命中回源编码，并按需落盘。
   * @param texts 待嵌入文本。
   * @param opts 嵌入选项（角色 / 归一化参与缓存键；批大小透传）。
   * @returns 与输入等长的向量列表。
   */
  public async embed(texts: readonly string[], opts?: EmbedOptions): Promise<readonly Embedding[]> {
    if (texts.length === 0) {
      return [];
    }
    const role = opts?.role ?? 'document';
    const normalize = opts?.normalize !== false;
    const keys = texts.map((text) => this.keyOf(text, role, normalize));

    const out: (Embedding | undefined)[] = new Array<Embedding | undefined>(texts.length);
    const missing: number[] = [];
    for (let i = 0; i < texts.length; i++) {
      // keys 与 texts 等长（同一 map 产出），下标必命中。
      const at = this.index.get(keys[i]!);
      if (at === undefined) {
        missing.push(i);
      } else {
        out[i] = this.vectorAt(at);
        this.hits += 1;
      }
    }

    for (let start = 0; start < missing.length; start += this.batchSize) {
      const chunk = missing.slice(start, start + this.batchSize);
      const vectors = await this.inner.embed(
        chunk.map((i) => texts[i]!),
        opts,
      );
      for (let j = 0; j < chunk.length; j++) {
        // chunk 的元素来自上面的下标循环（< texts.length），keys 与 texts 等长。
        const i = chunk[j]!;
        const vector = vectors[j];
        const key = keys[i]!;
        // 内层返回短数组时该槽位保持缺失，末尾补零向量（契约要求等长）。
        if (vector === undefined) {
          continue;
        }
        this.append(key, vector);
        out[i] = vector;
        this.misses += 1;
        // 只有 document 才计入落盘压力：query 文本几乎每次不同，落盘它们纯是磁盘浪费。
        if (role === 'document') {
          this.pending += 1;
        }
      }
    }

    if (role === 'document' && this.pending >= this.flushThreshold) {
      this.flush();
    }

    // 回源失败的槽位（内层返回短数组）补零向量：契约要求与输入等长，
    // 返回 undefined 会迫使每个调用方都写一遍收窄（且语义索引会静默漏条）。
    return Array.from({ length: out.length }, (_unused, index) => out[index] ?? new Array<number>(this.dim).fill(0));
  }

  /**
   * 把内存缓存落盘（幂等；无缓存路径或非脏时为空操作）。
   *
   * 2026-12-12 CR5 P2（R5-p23-6）：两个文件各自**原子**写（唯一临时文件 + rename），
   * `f32` 里带「行数 + keys 摘要 + 字节数」头，把 keys 与向量行序绑成一份可校验的产物；
   * 两次 rename 之间崩溃时，下一次读取因摘要/行数不符**整体拒用**（冷启动），绝不静默错位。
   *
   * **失败不抛**：缓存是加速层，磁盘满 / 权限不足绝不能让嵌入调用失败或拖垮主流程。
   * @returns 是否真的写入（false = 无路径 / 无脏条目 / 写入失败）。
   */
  public flush(): boolean {
    const keysPath = this.keysPath;
    const vectorsPath = this.vectorsPath;
    if (keysPath === undefined || vectorsPath === undefined || this.pending === 0) {
      return false;
    }
    try {
      mkdirSync(dirname(keysPath), { recursive: true });
      const keysText = this.keys.map((key) => `${key}\n`).join('');
      const payload = Buffer.from(
        this.data.buffer,
        this.data.byteOffset,
        this.count * this.dim * 4,
      );
      const header = JSON.stringify({
        version: DiskCachedEmbeddingAdapter.CACHE_VERSION,
        dim: this.dim,
        count: this.count,
        keysSha256: createHash('sha256').update(keysText, 'utf8').digest('hex'),
        payloadBytes: payload.byteLength,
      });
      const vectors = Buffer.concat([
        Buffer.from(`${DiskCachedEmbeddingAdapter.CACHE_MAGIC}\n${header}\n`, 'utf8'),
        payload,
      ]);
      // 顺序：先 keys（共享写入器）、后带摘要头的 vectors（本地原子字节写）。
      // 任一步失败都让磁盘态不一致 ⇒ 读取侧整体拒用，不存在「读到错位缓存」的窗口。
      AtomicFileWriter.writeSync(keysPath, keysText, { mode: 0o600 });
      DiskCachedEmbeddingAdapter.writeBytesAtomically(vectorsPath, vectors);
      this.pending = 0;
      return true;
    } catch (error) {
      log.warn(`diskCachedEmbedding.flushFailed（缓存不可写，继续纯内存运行）`, {
        keysPath,
        error: ErrorMessage.of(error),
      });
      // 不清零 pending：下次仍会尝试，避免一次瞬时失败让本进程此后永不落盘。
      return false;
    }
  }

  /**
   * 同步原子写字节（唯一临时文件 + rename；Windows 上占用错误有界退避重试）。
   *
   * 为什么不在适配器里复用 `AtomicFileWriter`：它对同步调用方只暴露**文本**写
   * （`writeSync` 固定 utf8 编码），而向量表是原始 Float32 字节；异步的 `writeBytes`
   * 无法在同步 `flush()` 里等待。临时名仍与共享写入器同构（同目录 + pid + 随机后缀），
   * 语义（读者只见旧完整文件或新完整文件）逐条一致。
   * @param target 目标路径。
   * @param bytes 完整字节。
   * @returns 无返回值。
   */
  private static writeBytesAtomically(target: string, bytes: Buffer): void {
    const dir = dirname(target);
    mkdirSync(dir, { recursive: true });
    const temp = join(dir, `.${basename(target)}.attestkern-${String(process.pid)}-${randomBytes(6).toString('hex')}.tmp`);
    let renamed = false;
    try {
      writeFileSync(temp, bytes, { mode: 0o600 });
      let last: unknown;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          renameSync(temp, target);
          renamed = true;
          return;
        } catch (error) {
          last = error;
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY' && code !== 'EEXIST') {
            throw error;
          }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(50, 2 ** attempt));
        }
      }
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `原子替换向量缓存失败（目标仍被占用）: ${String(last)}`);
    } finally {
      if (!renamed) {
        try {
          unlinkSync(temp);
        } catch {
          // 临时文件可能根本没创建；清理失败不影响原始错误。
        }
      }
    }
  }

  /** 缓存命中统计（观测出口）。
   * @returns 命中/未命中/条目数/脏条目数/是否落盘模式。
   */
  public stats(): DiskCachedEmbeddingStats {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.count,
      pending: this.pending,
      persistent: this.keysPath !== undefined,
    };
  }

  /**
   * 预热透传：内层提供 `preload` 时原样转发（缓存层不改变「把冷启动成本前置」的语义）。
   * @returns 内层预热结果；内层未实现时回 `{ok:true, ms:0, built:false}`（无成本可预热）。
   */
  public async preload(): Promise<EmbeddingPreloadOutcome> {
    if (this.inner.preload === undefined) {
      return { ok: true, ms: 0, built: false };
    }
    return this.inner.preload();
  }
}
