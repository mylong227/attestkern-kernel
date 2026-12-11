#!/usr/bin/env node
/**
 * 冷索引 TTL 停顿隔离探针（M62，M8-P3 遗留补测）。
 *
 * M8 底稿 §4 的 P3 裁决：「冷索引分片让出事件循环」因基准探针未隔离「TTL 过期停顿」形态
 * 而不做。本探针把三种形态分开测——
 *   1. coldBuild：全量冷索引（walk + 读 + 内容哈希 + 倒排）；
 *   2. revalidate（TTL 到期、内容未变）：**同步重扫 + 全量重哈希**——TTL 过期停顿的真实形态
 *      （内容签名增量复用让重建免了，但重扫/重哈希本身还是同步重活）；
 *   3. incremental（TTL 到期且单文件变更）：增量重建（变化文件才重灌词项）。
 *
 * 数据裁决口径（回填 history/RESEARCH-2026-11.md §5）：revalidate 停顿占会话单步预算
 * （热稳态 ~1ms/步）多少倍——若 ≥100× 且随文件数线性放大，分片让出值得立项；否则维持不做。
 *
 * 运行：`node scripts/bench/coldIndexStall.ts`（需先 npm run build；零依赖，无 --expose-gc 要求）。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ThrownError } from '../lib/thrownError.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** dist `CorpusIndexCache` 实例的最小调用面（脚本只读取索引并释放）。 */
interface CorpusIndexCachePort {
  /** 取（必要时重建）索引快照。 */
  getAsync(root: string): Promise<{ readonly files?: readonly unknown[] } | undefined>;
  /** 释放缓存资源。 */
  dispose(): void;
}

/** dist `CorpusIndexCache` 构造器的最小形状。 */
type CorpusIndexCacheCtor = new (options: { readonly ttlMs: number }) => CorpusIndexCachePort;

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行），调用点按最小结构面收窄。 */
const importDist = async <T>(relPath: string): Promise<T> => {
  const url = new URL(`file:///${repoRoot.replace(/\\/g, '/')}/dist/${relPath}`);
  try {
    return (await import(url.href)) as T;
  } catch (error) {
    throw new Error(
      `无法加载 dist/${relPath}（${ThrownError.codeOrMessageOf(error)}）。先执行 npm run build。`,
    );
  }
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node scripts/bench/coldIndexStall.ts [文件数] [每文件字符数]');
  process.exit(0);
}

const FILE_COUNT = Number(process.argv[2] ?? 400);
const FILE_CHARS = Number(process.argv[3] ?? 2000);
const TTL_MS = 100;
const SETTLE_MS = TTL_MS + 50;

const { CorpusIndexCache } = await importDist<{ readonly CorpusIndexCache: CorpusIndexCacheCtor }>(
  'kernel/context/corpusIndexCache.js',
);

/** 构造临时工作区：FILE_COUNT 个 .ts 文件（每文件一个导出函数 + 确定性正文，进符号索引）。 */
const makeWorkspace = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'cold-index-stall-'));
  for (let i = 0; i < FILE_COUNT; i++) {
    const body = Array.from({ length: FILE_CHARS }, (_, k) => String.fromCharCode(97 + ((i * 31 + k) % 26))).join('');
    writeFileSync(
      join(root, `file-${String(i).padStart(4, '0')}.ts`),
      `// 模块 ${i}\nexport const value_${i} = '${body.slice(0, 64)}';\nexport function handler_${i}(input: number): number {\n  const body = '${body}';\n  return input + ${i} + body.length;\n}\n`,
    );
  }
  return root;
};

const root = makeWorkspace();
const cache = new CorpusIndexCache({ ttlMs: TTL_MS });
try {
  // 1. coldBuild：全量冷索引。
  const t0 = performance.now();
  const first = await cache.getAsync(root);
  const coldMs = +(performance.now() - t0).toFixed(1);
  const indexedFiles = first?.files?.length ?? null;

  // 2. revalidate：TTL 到期 + 内容未变 ⇒ 同步重扫 + 全量重哈希（「TTL 过期停顿」形态）。
  await new Promise((resolveTick) => setTimeout(resolveTick, SETTLE_MS));
  const t1 = performance.now();
  await cache.getAsync(root);
  const revalidateMs = +(performance.now() - t1).toFixed(1);

  // 3. incremental：TTL 到期 + 单文件变更 ⇒ 内容签名增量复用（只重建变化文件）。
  writeFileSync(join(root, 'file-0000.ts'), `// 模块 0\nexport const changed = ${Date.now() % 100000};\n`);
  await new Promise((resolveTick) => setTimeout(resolveTick, SETTLE_MS));
  const t2 = performance.now();
  await cache.getAsync(root);
  const incrementalMs = +(performance.now() - t2).toFixed(1);

  const verdict =
    revalidateMs >= 100
      ? 'revalidate 停顿 ≥100×热稳态单步（~1ms）：分片让出值得立项'
      : 'revalidate 停顿 <100×热稳态单步：维持 M8-P3「不做」裁决';
  const report = {
    fileCount: FILE_COUNT,
    fileChars: FILE_CHARS,
    indexedFiles,
    coldMs,
    revalidateMs,
    incrementalMs,
    ratioRevalidateVsCold: +(revalidateMs / Math.max(coldMs, 0.01)).toFixed(3),
    verdict,
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  cache.dispose();
  rmSync(root, { recursive: true, force: true });
}
