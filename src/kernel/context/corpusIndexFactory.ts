import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { ENV, KernelEnv } from '../config/kernelEnv.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { log } from '../util/logger.ts';
import { ContextEngine, type IndexedCorpus } from './contextEngine.ts';
import type { CorpusFileArtifact } from './corpusFileArtifact.ts';
import { CorpusFileParser } from './corpusFileParser.ts';
import type { CacheEntry } from "./corpusIndexFactory/cacheEntry.ts";

/**
 * 语料索引条目工厂（R7 上帝类收口，从 `CorpusIndexCache` 尾部纯静态块整体外移）：
 * 选项归一化 / 条目构造 / 字节估算 / TTL / 内容签名 / 冷索引构建（同步与异步）——
 * 全部无实例状态的纯函数族。行为不变承诺：逐字搬迁（`CorpusIndexCache.*` → 
 * `CorpusIndexFactory.*`），既有测试为准。
 */
export const DEFAULT_TTL_MS = 30_000;

export class CorpusIndexFactory {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 归一化正数选项（非法/非正回落默认）。
   * @param value 输入值。
   * @param fallback 默认值。
   * @returns 正数。
   */
  public static positiveOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : fallback;
  }

  /** 归一化非负数选项（非法/负数回落默认；0 合法关闭）。
   * @param value 输入值。
   * @param fallback 默认值。
   * @returns 非负数。
   */
  public static nonNegativeOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : fallback;
  }

/**
   * 构造缓存条目（统一计算估算字节，避免各写入点漏算）。
   * @param corpus 语料。
   * @param artifacts 逐文件产物。
   * @param indexedAt 索引时刻。
   * @param contentSig 内容签名。
   * @param statSig 轻量 stat 签名。
   * @param lastAccess 最近访问时刻（缺省同索引时刻）。
   * @returns 缓存条目。
   */
    public static makeEntry = (
    corpus: IndexedCorpus,
    artifacts: ReadonlyMap<string, CorpusFileArtifact>,
    indexedAt: number,
    contentSig: string,
    statSig: string,
    lastAccess: number = indexedAt,
  ): CacheEntry => ({
    corpus,
    indexedAt,
    lastAccess,
    contentSig,
    statSig,
    artifacts,
    estimatedBytes: CorpusIndexFactory.estimateBytes(corpus, artifacts),
  });

/**
   * 估算条目堆占用（**近似值**，用于相对预算而非 RSS 承诺）。
   *
   * 口径：文件正文 UTF-16 字符 ×2；两套 BM25 文档 token 按 48 字节/词估算（typed 文档 +
   * packed 倒排的摊销）；artifacts 已改「单串编码」，按字符 ×2；符号节点按 128 字节/个；
   * 另加 1 MiB 固定开销。2026-10-23 压缩后实测 `src/` 63.6 MB、全仓 108.9 MB（RSS 280.8 MB），
   * 估算用于相对预算，不作为 RSS 承诺。
   * @param corpus 语料。
   * @param artifacts 逐文件产物。
   * @returns 估算字节数。
   */
    public static estimateBytes = (
    corpus: IndexedCorpus,
    artifacts: ReadonlyMap<string, CorpusFileArtifact>,
  ): number => {
    let chars = 0;
    for (const text of corpus.fileText.values()) chars += text.length;
    let artifactChars = 0;
    for (const artifact of artifacts.values()) {
      artifactChars += artifact.fileDoc.length;
      for (const doc of artifact.symbolDocs) artifactChars += doc.length;
    }
    const docTokens = corpus.symbolIndex.tokenCount + corpus.fileIndex.tokenCount;
    return 1024 * 1024 + chars * 2 + docTokens * 48 + artifactChars * 2 + corpus.symbols.length * 128;
  };

/**
   * 索引 TTL（毫秒）：显式选项 > env > 默认。
   * @param override 显式 TTL（undefined = 读 env/default）。
   * @returns TTL 毫秒数。
   */
    public static ttlMs = (override: number | undefined): number => {
    if (override !== undefined) return override;
    const raw = Number(KernelEnv.raw(ENV.repoMapTtlMs));
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TTL_MS;
  };

/**
   * 计算某 root 下「参与索引的文件集合 + 各自内容哈希」签名。
   *
   * 用 `ContextEngine.walk`（与 `indexCorpus` 同一套忽略清单与三道上限）枚举文件，
   * 再逐个读取文件内容并哈希。签名相等 ⇒ 语料无需重建。内容哈希而非 mtime：
   * mtime 同毫秒/被保留时会假阴性，touch/git 回写时会假阳性；内容本身才是判据。
   * @param root workspace 根路径。
   * @returns `rel → sha1`；根不可枚举或任一文件不可读时返回 null。
   */
    public static contentHashes = (root: string): ReadonlyMap<string, string> | null => {
    try {
      const rels: string[] = [];
      ContextEngine.walk(root, root, rels, {
        maxFiles: ContextEngine.MAX_FILES,
        maxTotalBytes: ContextEngine.MAX_TOTAL_BYTES,
        maxFileBytes: ContextEngine.MAX_FILE_BYTES,
      });
      const hashes = new Map<string, string>();
      for (const rel of rels) {
        // 按原始字节哈希（不先转 utf8）：与 indexCorpus 读同一份磁盘字节。
        const bytes = readFileSync(join(root, rel.split('/').join(sep)));
        hashes.set(rel, CorpusFileParser.hashOfBytes(bytes));
      }
      return hashes;
    } catch {
      return null;
    }
  };

/**
   * 由逐文件哈希表算出整体签名（`rel:hash` 排序后连接再哈希）。
   * @param hashes 逐文件哈希表。
   * @returns 内容签名串。
   */
    public static signatureOf = (hashes: ReadonlyMap<string, string>): string => {
    const parts: string[] = [];
    for (const [rel, digest] of hashes) parts.push(`${rel}:${digest}`);
    parts.sort();
    return createHash('sha1').update(parts.join('\n')).digest('hex');
  };

/**
   * 全量建索引（同时产出逐文件产物表）。
   * @param root workspace 根路径。
   * @returns 语料与产物表；失败返回 null（fail-closed）。
   */
    public static buildFresh = (
    root: string,
  ): {
    readonly corpus: IndexedCorpus;
    readonly artifacts: Map<string, CorpusFileArtifact>;
  } | null => {
    const artifacts = new Map<string, CorpusFileArtifact>();
    try {
      return {
        corpus: ContextEngine.indexCorpus(root, {
          morph: true,
          light: true,
          artifactSink: artifacts,
        }),
        artifacts,
      };
    } catch (error) {
      // ContextEngine.indexCorpus 的失败路径只抛 Error（AttestError/Node fs 错误）⇒ `instanceof`
      // 恒真、stack 恒有值；非 Error / 无 stack 的回退仅在外部替换实现时可达。
      /* v8 ignore next 1 */
      const stack = error instanceof Error ? error.stack : undefined;
      log.warn(`corpusIndexCache 索引失败（fail-closed 返回 null）`, {
        root,
        error: ErrorMessage.of(error),
        /* v8 ignore next 1 */
        ...(stack !== undefined ? { stack } : {}),
      });
      return null;
    }
  };

/**
   * 分块（可让出事件循环）的全量重建：与 `buildFresh` 同产物、同 fail-closed 语义。
   * @param root workspace 根路径。
   * @returns 语料与产物表；失败时为 null。
   */
    public static buildFreshAsync = async (
    root: string,
  ): Promise<{
    readonly corpus: IndexedCorpus;
    readonly artifacts: Map<string, CorpusFileArtifact>;
  } | null> => {
    const artifacts = new Map<string, CorpusFileArtifact>();
    try {
      return {
        corpus: await ContextEngine.indexCorpusAsync(root, {
          morph: true,
          light: true,
          artifactSink: artifacts,
        }),
        artifacts,
      };
    } catch (error) {
      // 同 buildFresh：indexCorpusAsync 只抛 Error，非 Error/无 stack 回退不可达。
      /* v8 ignore next 1 */
      const stack = error instanceof Error ? error.stack : undefined;
      log.warn(`corpusIndexCache 异步索引失败（fail-closed 返回 null）`, {
        root,
        error: ErrorMessage.of(error),
        /* v8 ignore next 1 */
        ...(stack !== undefined ? { stack } : {}),
      });
      return null;
    }
  };
}
export type { CacheEntry } from "./corpusIndexFactory/cacheEntry.ts";
