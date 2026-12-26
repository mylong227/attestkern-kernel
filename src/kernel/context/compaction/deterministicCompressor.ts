import { CompressionTextCache } from './deterministicCompressor/compressionTextCache.ts';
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
 * 文本收缩与字节计量缓存仅在当前实例内复用。
 */
export class DeterministicCompressor {
  private readonly encoder = new TextEncoder();
  private readonly shrinkCache = new CompressionTextCache(text => this.minifyJsonBlock(text));
  private readonly byteCache = new CompressionTextCache(text => this.encoder.encode(text).length);

  /** 每个压缩器独立持有两张表，诊断时仅报告条目数和键字符数。 */
  public cacheStats() {
    return Object.freeze({ shrink: this.shrinkCache.stats(), bytes: this.byteCache.stats() });
  }

  /** UTF-8 字节数（token 成本的真实代理；结果按文本有界缓存）。 */
  public byteLength(text: string): number {
    return this.byteCache.get(text);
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
    // 2026-11-03（盘点 BLOCKER 修复）：原先还会 `collapseBlankLines`——删行尾空白并把
    // 3+ 空行压成 2。那**不是无损**：补丁上下文/YAML 正文里的行尾空格与空行数是内容，
    // 在模型看到之前改写它们会让 patch 应用失配、diff 校验漂移。收缩现在只做有护栏的
    // JSON 紧凑化（字面量逐一核对，见 minifyJsonBlock），其余逐字节原样。
    // 未变化的文本也缓存：长会话里绝大多数消息在相邻两步之间不变，命中即 O(1)。
    return this.shrinkCache.get(text);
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
}
