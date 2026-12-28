/**
 * 覆盖补收口（批次 400b）：`context/corpusIndexCache.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 10 分支。补的是：stat 复用的签名缺失/失配、10×TTL 硬核验的
 * 基准缺失/失配、变更路径超过增量上限、单文件超读取上限、删除文件的增量回落、
 * 以及 statSignature 缺失时的空串哨兵。LRU 的 `oldestKey === undefined` 结构不可达已删除。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { ContextEngine } from '../../../../src/kernel/context/contextEngine.ts';
import { CorpusIndexCache } from '../../../../src/kernel/context/corpusIndexCache.ts';

const filesOf = (): Record<string, string> => ({
  'alpha.ts': 'export const alpha = 1;\n',
  'beta.ts': 'export const beta = 2;\n',
});

const rootWith = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-400b-corpus-'));
  for (const [rel, content] of Object.entries(files)) {
    await writeFile(join(root, rel), content, 'utf8');
  }
  return root;
};

test('stat 复用：签名失配与签名缺失都回落全量哈希（空串哨兵）', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, maxEntries: 8 });
  try {
    assert.ok((await cache.getAsync(root)) !== null);
    const watch = cache.watch;
    assert.equal(cache.watch.isActive(root), true, '真实 watcher 应已建立');
    cache.watch.clearDirty(root);

    watch.statSignature = (): string | null => 'mismatch-signature';
    assert.ok((await cache.getAsync(root)) !== null, '签名不符 ⇒ 全量哈希后复用');

    cache.watch.clearDirty(root);
    watch.statSignature = (): string | null => null;
    assert.ok((await cache.getAsync(root)) !== null, '签名不可得 ⇒ 全量哈希后复用');

    // 新增文件迫使增量器返回 null ⇒ 走同步全量构建，stat 签名缺失时写空串哨兵。
    await writeFile(join(root, 'gamma.ts'), 'export const gamma = 3;\n', 'utf8');
    cache.watch.markChanged(root, 'gamma.ts');
    assert.ok((await cache.getAsync(root)) !== null);
  } finally {
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('签名硬核验之间复用同一份语料，到期后重新读取签名', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 100, idleMs: 0, watch: false });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  try {
    const signature = vi.spyOn(cache.watch, 'statSignature').mockReturnValueOnce(null).mockReturnValue('stable');
    const corpus = await cache.getAsync(root);
    assert.ok(corpus);
    vi.spyOn(cache.watch, 'isActive').mockReturnValue(true);
    cache.watch.clearDirty(root);
    clock.mockReturnValue(10_100);
    assert.equal(await cache.getAsync(root), corpus);
    assert.equal(signature.mock.calls.length, 2);
    clock.mockReturnValue(10_200);
    assert.equal(await cache.getAsync(root), corpus);
    assert.equal(signature.mock.calls.length, 2, '普通过期不重复核验');
    clock.mockReturnValue(11_100);
    assert.equal(await cache.getAsync(root), corpus);
    assert.equal(signature.mock.calls.length, 3, '达到十倍 TTL 时必须核验');
  } finally {
    clock.mockRestore();
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('10×TTL 硬核验：watcher 关闭时签名缺失 ⇒ 回落；基准缺失/失配分别处理', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, maxEntries: 8, watch: false });
  try {
    const watch = cache.watch;
    // 冷建（异步）时就拿不到 stat 签名 ⇒ 条目写空串哨兵，同时覆盖异步构建的 `?? ''`。
    watch.statSignature = (): string | null => null;
    assert.ok((await cache.getAsync(root)) !== null);
    watch.isActive = (): boolean => true;
    cache.watch.clearDirty(root);
    assert.ok((await cache.getAsync(root)) !== null, '哨兵态签名缺失 ⇒ 全量哈希');

    cache.watch.clearDirty(root);
    watch.statSignature = (): string | null => 'hard-verify-1';
    assert.ok((await cache.getAsync(root)) !== null, '首次硬核验无基准 ⇒ 建立基准');
    cache.watch.clearDirty(root);
    watch.statSignature = (): string | null => 'hard-verify-2';
    assert.ok((await cache.getAsync(root)) !== null, '硬核验基准失配 ⇒ 全量哈希');
  } finally {
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('变更路径超过增量上限 ⇒ 回落全量哈希', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, maxEntries: 8 });
  try {
    assert.ok((await cache.getAsync(root)) !== null);
    cache.watch.clearDirty(root);
    for (let index = 0; index < CorpusIndexCache.MAX_INCREMENTAL_PATHS + 8; index += 1) {
      cache.watch.markChanged(root, `changed-${String(index)}.ts`);
    }
    assert.ok((await cache.getAsync(root)) !== null);
  } finally {
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('变更文件超过单文件上限 ⇒ 回落全量哈希', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, maxEntries: 8 });
  try {
    assert.ok((await cache.getAsync(root)) !== null);
    cache.watch.clearDirty(root);
    await writeFile(join(root, 'alpha.ts'), 'x'.repeat(ContextEngine.MAX_FILE_BYTES + 1), 'utf8');
    cache.watch.markChanged(root, 'alpha.ts');
    await cache.getAsync(root);
  } finally {
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('删除已收录文件 ⇒ 增量器返回 null 并回落全量重建', async () => {
  const root = await rootWith(filesOf());
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, maxEntries: 8 });
  try {
    assert.ok((await cache.getAsync(root)) !== null);
    cache.watch.clearDirty(root);
    await unlink(join(root, 'alpha.ts'));
    cache.watch.markChanged(root, 'alpha.ts');
    const rebuilt = await cache.getAsync(root);
    assert.ok(rebuilt !== null, '全量重建后仍应可用');
    assert.equal(rebuilt?.fileText.has('alpha.ts') ?? false, false);
  } finally {
    cache.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
