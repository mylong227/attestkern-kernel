import type { SegmentKind } from "./deterministicCompressor/segmentKind.ts";
export type { CompressOptions } from "./deterministicCompressor/compressOptions.ts";
export type { CompressReport } from "./deterministicCompressor/compressReport.ts";
export type { CompressResult } from "./deterministicCompressor/compressResult.ts";
export type { CompressStageMetric } from "./deterministicCompressor/compressStageMetric.ts";
export type { ContextSegment } from "./deterministicCompressor/contextSegment.ts";
export type { SegmentKind } from "./deterministicCompressor/segmentKind.ts";

import type { ContextSegment } from "./deterministicCompressor/contextSegment.ts";
import type { CompressOptions } from "./deterministicCompressor/compressOptions.ts";
import type { CompressStageMetric } from "./deterministicCompressor/compressStageMetric.ts";
import type { CompressResult } from "./deterministicCompressor/compressResult.ts";

/**
 * 确定性上下文压缩引擎。
 * 把原 `compressContext` 及其私有/导出的纯函数归拢为类方法；
 * 无模块级可变状态（`encoder` 为无状态实例字段），可多实例并发使用。
 */
export class DeterministicCompressor {
  private readonly encoder = new TextEncoder();
  /** 无损收缩结果 LRU（键=原文；只缓存 256 B–256 KB 的文本，防大对象把缓存撑爆）。 */
  private readonly shrinkCache = new Map<string, string>();
  /** UTF-8 字节数 LRU（同样限长）。 */
  private readonly byteCache = new Map<string, number>();
  /** shrinkCache 当前键字符数（用于总字符预算；2026-11-08 审计 P2 引入）。 */
  private shrinkChars = 0;
  /** byteCache 当前键字符数（同上）。 */
  private byteChars = 0;
  /** 缓存条目上限（按条数；总字符量另由 {@link CACHE_TOTAL_TEXT_CHARS} 约束）。 */
  private static readonly CACHE_LIMIT = 1024;
  /** 可缓存文本的最大长度：超过则直接计算（避免 1 MB 消息 × 1024 条常驻）。 */
  private static readonly CACHE_MAX_TEXT = 256 * 1024;
  /**
   * 单张缓存表的**总字符预算**：1 Mi 字符（2026-11-08 审计 P2）。
   *
   * 旧实现只按条数封顶：1024 × 256K ≈ 0.5 GB 文本可常驻，长会话会真的把堆吃掉。
   * 现同时按「键字符数」计总量，超预算从最旧淘汰；单条上限仍为 {@link CACHE_MAX_TEXT}。
   */
  public static readonly CACHE_TOTAL_TEXT_CHARS = 1024 * 1024;

  /**
   * 命中有界缓存；命中后刷新 LRU 顺序。
   * @param cache 缓存表。
   * @param key 键。
   * @returns 命中值；未命中为 undefined。
   */
  private static cached<T>(cache: Map<string, T>, key: string): T | undefined {
    const hit = cache.get(key);
    if (hit === undefined) return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  /**
   * 写入有界缓存（超条数或总字符预算时从最旧淘汰）。
   * @param cache 缓存表。
   * @param key 键。
   * @param value 值。
   * @param usedChars 写入前的已占字符数。
   * @returns 写入后的已占字符数（供调用方回写字段）。
   */
  private remember<T>(cache: Map<string, T>, key: string, value: T, usedChars: number): number {
    if (key.length > DeterministicCompressor.CACHE_MAX_TEXT) return usedChars;
    let total = usedChars;
    if (!cache.has(key)) total += key.length;
    cache.set(key, value);
    while (
      (cache.size > DeterministicCompressor.CACHE_LIMIT ||
        total > DeterministicCompressor.CACHE_TOTAL_TEXT_CHARS) &&
      cache.size > 1
    ) {
      const oldest = cache.keys().next();
      // 循环条件保证 cache.size > 1 ⇒ 迭代器必有值，`done` 的假分支不可达（类型收口）。
      /* v8 ignore next 1 */
      if (oldest.done === true) break;
      cache.delete(oldest.value);
      total -= oldest.value.length;
    }
    return total;
  }

  /** UTF-8 字节数（token 成本的真实代理；结果按文本有界缓存）。 */
  public byteLength(text: string): number {
    const cached = DeterministicCompressor.cached(this.byteCache, text);
    if (cached !== undefined) return cached;
    const bytes = this.encoder.encode(text).length;
    this.byteChars = this.remember(this.byteCache, text, bytes, this.byteChars);
    return bytes;
  }

  /** 折叠空行与行尾空白。 */
  public collapseBlankLines(text: string): string {
    return text
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/u, ''))
      .join('\n')
      .replace(/\n{3,}/gu, '\n\n');
  }

  /**
   * 若整段是合法 JSON，则去缩进紧凑化；否则原样返回。
   *
   * **无损护栏（2026-10-03 修）**：`JSON.stringify(JSON.parse(t))` 并非字符级恒等——
   * 超过 `Number.MAX_SAFE_INTEGER` 的整数被 double 舍入（雪片 ID / uint64 哈希 / 纳秒时间戳
   * 被静默改错值）、重复键只剩最后一个、`1.0`→`1` / `1e2`→`100` 字面量改写。修复后只有
   * 「收缩前后**全部数值字面量逐一相同**」才替换，否则整段原样返回（宁可不省也不篡改）。
   * 该判据同时覆盖重复键丢失（被丢值若含数字则字面量集合必变化；纯字母重复键是
   * 已知残留，实践中工具/模型产出的 JSON 均为规范化输出，未见此形态）。
   * @param text 待检查文本。
   * @returns 紧凑化文本（确认无损时）或原文（非 JSON / 解析失败 / 字面量有变时）。
   */
  public minifyJsonBlock(text: string): string {
    const trimmed = text.trim();
    const isJsonLike =
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'));
    if (!isJsonLike) {
      return text;
    }
    try {
      const minified = JSON.stringify(JSON.parse(trimmed) as unknown);
      if (!DeterministicCompressor.sameNumberLiterals(trimmed, minified)) {
        return text;
      }
      return minified;
    } catch {
      return text;
    }
  }

  /**
   * 两段文本中的数值字面量多重集是否完全一致（无损判据，见 {@link minifyJsonBlock}）。
   * 字符串内部的数字在两侧原样保留，天然对齐；正则只求「够宽」不求语法精确——
   * 误匹配只会让判据更保守（多拦、绝不放过）。
   * @param before 收缩前文本。
   * @param after 收缩后文本。
   * @returns 全部数值字面量（排序后逐一对上）一致时 true。
   */
  private static sameNumberLiterals(before: string, after: string): boolean {
    const pick = (text: string): readonly string[] =>
      (text.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu) ?? []).sort();
    const beforeLiterals = pick(before);
    const afterLiterals = pick(after);
    if (beforeLiterals.length !== afterLiterals.length) {
      return false;
    }
    return beforeLiterals.every((literal, index) => literal === afterLiterals[index]);
  }

  /**
   * **无损子集**收缩：只裁「确定冗余」——行尾空白、3+ 连续空行、整段 JSON 的缩进，
   * **不删任何字符级事实**（不截断、不省略、不摘要）。因此可安全作用于**发往模型的每一条消息**，
   * 且天然满足三大定律（幂等 / 单调 / 保序）。
   *
   * 与 `compress` 的分工：`compress` 面向**分片列表**（含截断与历史折叠，有信息损失）；
   * `shrinkLossless` 面向**单条消息文本**，是可无条件施加的前置归一化。
   * @param text 待收缩的单条文本。
   * @returns 收缩后的文本（无可裁冗余时逐字节原样返回）。
   */
  public shrinkLossless(text: string): string {
    if (text === '') {
      return text;
    }
    const cached = DeterministicCompressor.cached(this.shrinkCache, text);
    if (cached !== undefined) return cached;
    // 2026-11-03（盘点 BLOCKER 修复）：原先还会 `collapseBlankLines`——删行尾空白并把
    // 3+ 空行压成 2。那**不是无损**：补丁上下文/YAML 正文里的行尾空格与空行数是内容，
    // 在模型看到之前改写它们会让 patch 应用失配、diff 校验漂移。收缩现在只做有护栏的
    // JSON 紧凑化（字面量逐一核对，见 minifyJsonBlock），其余逐字节原样。
    const shrunk = this.minifyJsonBlock(text);
    // 未变化的文本也缓存：长会话里绝大多数消息在相邻两步之间不变，命中即 O(1)。
    this.shrinkChars = this.remember(this.shrinkCache, text, shrunk, this.shrinkChars);
    return shrunk;
  }

  /**
   * 超长输出截断：保留头部与尾部，**中段替换为带原始行数的省略标记**。
   * 省略标记保留可追溯信息（共几行、省略几行），不制造幻觉。
   * 幂等：行数 ≤ maxLines 时原样返回；截断结果自身行数也**恒 ≤ maxLines**
   * （省略标记占 1 行的预算已计入），故再压缩一次仍是稳定点。
   * @param text 待截断的单条文本。
   * @param maxLines 截断后允许的最大行数（含省略标记行）。
   * @param headLines 期望保留的头部行数（超过预算时按预算收敛）。
   * @param tailLines 期望保留的尾部行数（超过预算时按预算收敛）。
   * @returns 截断后的文本；行数未超限时逐字节原样返回。
   */
  public truncateLongOutput(
    text: string,
    maxLines: number,
    headLines: number,
    tailLines: number,
  ): string {
    const lines = text.split('\n');
    if (lines.length <= maxLines) {
      return text;
    }
    // 预算分配：省略标记恒占 1 行，头部/尾部在该预算内按 headLines/tailLines 收敛。
    // 原实现只按 lines.length 收敛、与 maxLines 无关，当 headLines+tailLines ≥ maxLines 时
    // 会「保留全部行 + 追加标记」⇒ 文本逐轮变长、幂等/单调失效、ratio > 1。
    const budget = Math.max(0, maxLines - 1);
    const keep = Math.max(0, Math.min(headLines, budget, lines.length));
    const tailKeep = Math.max(0, Math.min(tailLines, budget - keep, lines.length - keep));
    const head = lines.slice(0, keep);
    const tail = tailKeep > 0 ? lines.slice(lines.length - tailKeep) : [];
    const omitted = lines.length - keep - tailKeep;
    return [...head, `… [${omitted} lines omitted of ${lines.length}]`, ...tail].join('\n');
  }

  /** 去除内容完全相同的重复分片，保留首次出现（保序）。 */
  public deduplicateSegments(segments: readonly ContextSegment[]): readonly ContextSegment[] {
    const seen = new Set<string>();
    const out: ContextSegment[] = [];
    for (const segment of segments) {
      const fingerprint = `${segment.kind}\u0000${segment.text}`;
      if (seen.has(fingerprint)) {
        continue;
      }
      seen.add(fingerprint);
      out.push(segment);
    }
    return out;
  }

  /** 把第 N 条之后的对话轮次折叠为单行摘要；已折叠（kind==='history'）的不再处理。 */
  public foldHistorySegments(
    segments: readonly ContextSegment[],
    foldAfter: number,
  ): readonly ContextSegment[] {
    let dialogueIndex = 0;
    return segments.map((segment) => {
      const isDialogue = segment.kind === 'user' || segment.kind === 'assistant';
      if (!isDialogue) {
        return segment;
      }
      dialogueIndex += 1;
      if (dialogueIndex <= foldAfter) {
        return segment;
      }
      const preview = segment.text.replace(/\s+/gu, ' ').trim().slice(0, 80);
      return {
        key: segment.key,
        kind: 'history' as SegmentKind,
        text: `[folded #${dialogueIndex}] ${preview}…`,
      };
    });
  }

  /** 计算分片总字节数。 */
  private totalBytes(segments: readonly ContextSegment[]): number {
    let total = 0;
    for (const segment of segments) {
      total += this.byteLength(segment.text);
    }
    return total;
  }

  /**
   * 确定性上下文压缩主入口。
   * 按「去空行 → JSON 紧凑 → 去重 → 长输出截断 → 历史折叠」顺序施加，全程纯函数。
   */
  public compress(
    segments: readonly ContextSegment[],
    options: CompressOptions = {},
  ): CompressResult {
    const maxLines = options.maxLines ?? 200;
    const headLines = options.headLines ?? 40;
    const tailLines = options.tailLines ?? 40;
    const foldAfter = options.foldAfter ?? 8;
    const doMinify = options.minifyJson ?? true;
    const doDedupe = options.dedupe ?? true;
    // 盘点修复：空白折叠默认**关**——对补丁/YAML 是改语义的操作（见 CompressOptions.collapseBlank）。
    const doCollapse = options.collapseBlank ?? false;

    const originalBytes = this.totalBytes(segments);
    const stages: CompressStageMetric[] = [];
    let current = segments;

    const stage = (name: string, next: readonly ContextSegment[]): void => {
      const before = this.totalBytes(current);
      const after = this.totalBytes(next);
      stages.push({ stage: name, savedBytes: Math.max(0, before - after) });
      current = next;
    };

    if (doCollapse) {
      stage(
        'collapse-blank',
        current.map((segment) => ({ ...segment, text: this.collapseBlankLines(segment.text) })),
      );
    }

    if (doMinify) {
      stage(
        'minify-json',
        current.map((segment) => ({ ...segment, text: this.minifyJsonBlock(segment.text) })),
      );
    }

    if (doDedupe) {
      stage('dedupe', this.deduplicateSegments(current));
    }

    stage(
      'truncate-output',
      current.map((segment) => ({
        ...segment,
        text: this.truncateLongOutput(segment.text, maxLines, headLines, tailLines),
      })),
    );

    stage('fold-history', this.foldHistorySegments(current, foldAfter));

    const compressedBytes = this.totalBytes(current);
    return {
      segments: current,
      report: {
        originalBytes,
        compressedBytes,
        ratio: originalBytes === 0 ? 1 : compressedBytes / originalBytes,
        savedBytes: Math.max(0, originalBytes - compressedBytes),
        stages,
      },
    };
  }

  /** UTF-8 字节数（token 成本的真实代理）。 */
  public static byteLength(text: string): number {
    return compressor.byteLength(text);
  }

  /** 折叠空行与行尾空白。 */
  public static collapseBlankLines(text: string): string {
    return compressor.collapseBlankLines(text);
  }

  /** 若整段是合法 JSON，则去缩进紧凑化；否则原样返回。 */
  public static minifyJsonBlock(text: string): string {
    return compressor.minifyJsonBlock(text);
  }

  /**
   * **无损子集**收缩：只裁「确定冗余」（行尾空白 / 3+ 连续空行 / 整段 JSON 缩进），
   * 不删任何字符级事实；幂等、单调、保序。
   * @param text 待收缩的单条文本。
   * @returns 收缩后的文本。
   */
  public static shrinkLossless(text: string): string {
    return compressor.shrinkLossless(text);
  }

  /**
   * 超长输出截断：保留头部与尾部，**中段替换为带原始行数的省略标记**。
   * 省略标记保留可追溯信息（共几行、省略几行），不制造幻觉。
   * 幂等：行数 ≤ maxLines 时原样返回。
   */
  public static truncateLongOutput(
    text: string,
    maxLines: number,
    headLines: number,
    tailLines: number,
  ): string {
    return compressor.truncateLongOutput(text, maxLines, headLines, tailLines);
  }

  /** 去除内容完全相同的重复分片，保留首次出现（保序）。 */
  public static deduplicateSegments(
    segments: readonly ContextSegment[],
  ): readonly ContextSegment[] {
    return compressor.deduplicateSegments(segments);
  }

  /** 把第 N 条之后的对话轮次折叠为单行摘要；已折叠（kind==='history'）的不再处理。 */
  public static foldHistorySegments(
    segments: readonly ContextSegment[],
    foldAfter: number,
  ): readonly ContextSegment[] {
    return compressor.foldHistorySegments(segments, foldAfter);
  }

  /**
   * 确定性上下文压缩主入口。
   * 按「去空行 → JSON 紧凑 → 去重 → 长输出截断 → 历史折叠」顺序施加，全程纯函数。
   */
  public static compressContext(
    segments: readonly ContextSegment[],
    options: CompressOptions = {},
  ): CompressResult {
    return compressor.compress(segments, options);
  }
}

// ---- 门面兼容：保留原函数名，委托单例 ----
const compressor = new DeterministicCompressor();
