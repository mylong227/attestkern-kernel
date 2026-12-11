/**
 * wave8 / core：媒体 / 嵌入缓存 / 加密凭据三处适配器的降级与缺省分支。
 *
 * - `SharpImageResizer`：用 `vi.doMock('sharp')` 注入「非函数导出 / 导入抛错」两态，
 *   证明不可用时恒返回 undefined（不假装缩过），**不加载真实媒体库**。
 * - `DiskCachedEmbeddingAdapter`：内层返回短数组（缺向量槽位）时的补零与统计口径。
 * - `CryptoVault`：未显式给 envVar 时走默认环境变量名；无文件回退时的进程内临时密钥。
 *
 * 临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { DiskCachedEmbeddingAdapter } from '../../../../src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts';
import { MemoryKv } from '../../../../src/kernel/adapters/kv/memoryKv.ts';
import { CryptoVault } from '../../../../src/kernel/adapters/vault/cryptoVault.ts';
import type { Embedding } from '../../../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-adapters-'));
});

afterEach(() => {
  vi.doUnmock('sharp');
  vi.resetModules();
  rmSync(root, { recursive: true, force: true });
});

/** 内层嵌入端口桩：按文本返回 `dim` 维向量；`short` 模式少回一条（模拟上游截断）。 */
const innerOf = (options: { readonly dim: number; readonly short?: boolean }): EmbeddingPort => ({
  dim: options.dim,
  embed: async (texts: readonly string[]): Promise<readonly Embedding[]> => {
    const vectors = texts.map((text): Embedding => new Array<number>(options.dim).fill(text.length));
    return options.short === true ? vectors.slice(0, Math.max(0, vectors.length - 1)) : vectors;
  },
});

test('DiskCachedEmbeddingAdapter：显式 cacheName（键前缀分支）+ 内层短数组 ⇒ 缺槽补零', async () => {
  const inner = innerOf({ dim: 3, short: true });
  const adapter = new DiskCachedEmbeddingAdapter({
    inner,
    cacheDir: join(root, 'cache'),
    cacheName: 'cov-aa',
    batchSize: 2,
  });
  const vectors = await adapter.embed(['al', 'bob'], { role: 'document' });
  assert.equal(vectors.length, 2, '契约要求与输入等长');
  assert.deepEqual(vectors[0], [2, 2, 2]);
  assert.deepEqual(vectors[1], [0, 0, 0], '内层漏回的槽位必须补零，而不是缩数组');
  const stats = adapter.stats();
  assert.equal(stats.persistent, true);
  assert.equal(stats.misses, 1);
});

test('DiskCachedEmbeddingAdapter：query 角色不落盘（pending 不变），flush 幂等', async () => {
  const adapter = new DiskCachedEmbeddingAdapter({
    inner: innerOf({ dim: 2 }),
    cacheDir: join(root, 'cache-q'),
    flushThreshold: 1,
  });
  await adapter.embed(['q1'], { role: 'query', normalize: false });
  assert.equal(adapter.stats().pending, 0);
  assert.equal(adapter.flush(), false);
  await adapter.embed(['d1'], { role: 'document' });
  assert.equal(adapter.stats().pending, 0, '达到 flushThreshold 必须自动落盘');
  assert.equal(adapter.flush(), false, '已自动落盘 ⇒ 手动 flush 为空操作');
});

test('DiskCachedEmbeddingAdapter：不传 preload 的内层 ⇒ 返回「无可预热」的诚实结果', async () => {
  const adapter = new DiskCachedEmbeddingAdapter({ inner: innerOf({ dim: 2 }) });
  assert.deepEqual(await adapter.preload(), { ok: true, ms: 0, built: false });
});

test('SharpImageResizer：sharp 导出不是函数 ⇒ available=false、resize=undefined（不静默假装缩过）', async () => {
  vi.doMock('sharp', () => ({ default: 42 }));
  vi.resetModules();
  const mod = await import('../../../../src/kernel/adapters/media/sharpImageResizer.ts');
  const resizer = new mod.SharpImageResizer();
  assert.equal(await resizer.available(), false);
  const outcome = await resizer.resize({
    bytes: Buffer.from('not-an-image'),
    mediaType: 'image/png',
    maxBytes: 10,
    maxDimension: 10,
  });
  assert.equal(outcome, undefined);
});

test('SharpImageResizer：动态 import 抛错（未安装）⇒ 工厂缓存 null，后续调用零成本降级', async () => {
  vi.doMock('sharp', () => {
    throw new Error('sharp missing');
  });
  vi.resetModules();
  const mod = await import('../../../../src/kernel/adapters/media/sharpImageResizer.ts');
  const resizer = new mod.SharpImageResizer();
  assert.equal(await resizer.available(), false);
  assert.equal(await resizer.available(), false, '失败结果必须缓存（不反复尝试加载）');
});

test('SharpImageResizer：工厂可用但解码失败 ⇒ resize 返回 undefined（错误不外抛）', async () => {
  const fakeFactory = (): { metadata: () => Promise<Record<string, unknown>> } => ({
    metadata: async () => {
      throw new Error('decode failed');
    },
  });
  vi.doMock('sharp', () => ({ default: fakeFactory }));
  vi.resetModules();
  const mod = await import('../../../../src/kernel/adapters/media/sharpImageResizer.ts');
  const resizer = new mod.SharpImageResizer();
  assert.equal(await resizer.available(), true);
  const outcome = await resizer.resize({
    bytes: Buffer.from('x'),
    mediaType: 'image/png',
    maxBytes: 10,
    maxDimension: 10,
  });
  assert.equal(outcome, undefined);
});

test('CryptoVault：不传 envVar ⇒ 走缺省 ATTESTKERN_VAULT_KEY，无密钥源时用进程内临时密钥', async () => {
  const previous = process.env.ATTESTKERN_VAULT_KEY;
  delete process.env.ATTESTKERN_VAULT_KEY;
  try {
    const vault = new CryptoVault({ kv: new MemoryKv() });
    await vault.setSecret('token', 's3cret');
    assert.equal(await vault.getSecret('token'), 's3cret');
    assert.equal(await vault.hasSecret('token'), true);
    assert.deepEqual(await vault.listSecrets(), ['token']);
    assert.equal(await vault.deleteSecret('token'), true);
    assert.equal(await vault.deleteSecret('token'), false);
    await vault.close();
  } finally {
    if (previous !== undefined) process.env.ATTESTKERN_VAULT_KEY = previous;
  }
});

test('CryptoVault：密钥文件缺失时自动生成并可在新实例复用（跨实例解密）', async () => {
  const keyFile = join(root, 'vault.key');
  const kv = new MemoryKv();
  const writer = new CryptoVault({ kv, keyFile, envVar: 'ATTESTKERN_COV_AA_VAULT_MISSING' });
  await writer.setSecret('k', 'v');
  const reader = new CryptoVault({ kv, keyFile, envVar: 'ATTESTKERN_COV_AA_VAULT_MISSING' });
  assert.equal(await reader.getSecret('k'), 'v');
  await reader.close();
});
