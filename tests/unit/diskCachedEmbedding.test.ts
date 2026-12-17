import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DiskCachedEmbeddingAdapter } from '../../src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts';
import type { Embedding } from '../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../src/contracts/ports/model/embedding/embeddingPort.ts';
import type { EmbedOptions } from '../../src/contracts/ports/model/embedding/embedOptions.ts';

/** 确定性假嵌入端口：向量 = 文本长度铺满维度，并记录调用次数（用于断言「有没有回源」）。 */
class FakeEmbedding implements EmbeddingPort {
  /** 维度。 */
  public readonly dim: number;
  /** 模型身份（参与缓存键）。 */
  public readonly modelId: string;
  /** 回源调用次数。 */
  public calls = 0;

  /**
   * @param dim 维度。
   * @param modelId 模型身份。
   */
  public constructor(dim = 4, modelId = 'fake-model') {
    this.dim = dim;
    this.modelId = modelId;
  }

  /**
   * 把每条文本编码成「长度铺满维度」的确定性向量。
   * @param texts 文本列表。
   * @param _opts 选项（本假实现不使用，但参与缓存键的计算在被测类里）。
   * @returns 向量列表。
   */
  public async embed(
    texts: readonly string[],
    _opts?: EmbedOptions,
  ): Promise<readonly Embedding[]> {
    this.calls += 1;
    return texts.map((t) => new Array<number>(this.dim).fill(t.length));
  }
}

/** 造一个临时缓存目录。
 * @returns 目录绝对路径。
 */
const renameFaults = vi.hoisted(() => [] as string[]);
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      const code = to.endsWith('.f32') ? renameFaults.shift() : undefined;
      if (code !== undefined) throw Object.assign(new Error(code), { code });
      fs.renameSync(from, to);
    },
  };
});

const cacheDir = (): string => mkdtempSync(join(tmpdir(), 'attestkern-veccache-'));

test('向量文件临时占用会重试，持久失败清理临时文件并保留下次写入机会', async () => {
  const dir = cacheDir();
  try {
    const writer = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(2, 'fake-model'), cacheDir: dir, cacheName: 'busy', flushThreshold: 100,
    });
    await writer.embed(['alpha'], { role: 'document' });
    renameFaults.push('EIO');
    assert.equal(writer.flush(), false);
    assert.equal(renameFaults.length, 0);
    renameFaults.push(...Array<string>(8).fill('EBUSY'));
    assert.equal(writer.flush(), false);
    assert.equal(renameFaults.length, 0);
    assert.ok(readdirSync(dir).every((name) => !name.endsWith('.tmp')));
    renameFaults.push('EPERM', 'EACCES', 'EEXIST');
    assert.equal(writer.flush(), true);
    assert.equal(renameFaults.length, 0);
    assert.equal(writer.flush(), false);
  } finally {
    renameFaults.length = 0;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('向量缓存只接收完整旧格式行，拒绝头截断、版本不符、维度或计数错误', async () => {
  const dir = cacheDir();
  try {
    const open = () => new DiskCachedEmbeddingAdapter({ inner: new FakeEmbedding(2, 'fake'), cacheDir: dir, cacheName: 'c1' });
    const writer = open();
    await writer.embed(['alpha'], { role: 'document' });
    assert.equal(writer.flush(), true);
    const path = join(dir, 'c1.f32');
    const bytes = readFileSync(path);
    const header = JSON.parse(bytes.toString('utf8').split('\n')[1]!) as Record<string, unknown>;
    const payload = bytes.subarray(-8);
    for (const changes of [{ version: 2 }, { dim: 3 }, { count: 2 }]) {
      writeFileSync(path, Buffer.concat([Buffer.from(`AKEMB1\n${JSON.stringify({ ...header, ...changes })}\n`), payload]));
      assert.equal(open().stats().entries, 0);
    }
    for (const malformed of ['AKEMB1\n{}', 'AKEMB1\n{}\n', payload.subarray(1)]) {
      writeFileSync(path, malformed);
      assert.equal(open().stats().entries, 0);
    }
    writeFileSync(path, payload);
    assert.equal(open().stats().entries, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 跨实例（模拟进程重启）命中磁盘缓存，不再回源编码', async () => {
  const dir = cacheDir();
  try {
    const inner = new FakeEmbedding();
    const first = new DiskCachedEmbeddingAdapter({ inner, cacheDir: dir, cacheName: 'c1' });
    const out1 = await first.embed(['alpha', 'beta'], { role: 'document' });
    assert.deepEqual(out1, [
      [5, 5, 5, 5],
      [4, 4, 4, 4],
    ]);
    assert.strictEqual(inner.calls, 1);
    assert.strictEqual(first.flush(), true);

    // 新实例 + 新内层端口 = 进程重启：应当全部命中磁盘，内层一次都不被调用。
    const inner2 = new FakeEmbedding();
    const second = new DiskCachedEmbeddingAdapter({
      inner: inner2,
      cacheDir: dir,
      cacheName: 'c1',
    });
    const out2 = await second.embed(['alpha', 'beta'], { role: 'document' });
    assert.deepEqual(out2, out1);
    assert.strictEqual(inner2.calls, 0, '重启后应命中磁盘缓存，零回源');
    assert.deepEqual(second.stats(), {
      hits: 2,
      misses: 0,
      entries: 2,
      pending: 0,
      persistent: true,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 命中缓存时落盘口径是「只有新增才脏」，未新增不重复写盘', async () => {
  const dir = cacheDir();
  try {
    const inner = new FakeEmbedding();
    const adapter = new DiskCachedEmbeddingAdapter({
      inner,
      cacheDir: dir,
      cacheName: 'c1',
      flushThreshold: 1000,
    });
    await adapter.embed(['alpha'], { role: 'document' });
    assert.strictEqual(adapter.stats().pending, 1);
    // 第二次请求同一文本 ⇒ 全命中 ⇒ 不应产生新的脏条目，也不应写盘。
    assert.strictEqual(adapter.flush(), true);
    await adapter.embed(['alpha'], { role: 'document' });
    assert.strictEqual(adapter.stats().pending, 0);
    assert.strictEqual(adapter.flush(), false, '无脏条目时 flush 是空操作');
    assert.strictEqual(inner.calls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: query 角色向量不产生落盘压力（查询文本每次都不同）', async () => {
  const dir = cacheDir();
  try {
    const inner = new FakeEmbedding();
    const adapter = new DiskCachedEmbeddingAdapter({
      inner,
      cacheDir: dir,
      cacheName: 'c1',
      flushThreshold: 1,
    });
    await adapter.embed(['a query'], { role: 'query' });
    assert.strictEqual(adapter.stats().pending, 0, 'query 不应计入脏条目');
    assert.strictEqual(adapter.flush(), false);
    assert.strictEqual(inner.calls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 换模型（modelId 变化）⇒ 整体不命中，绝不复用旧模型向量', async () => {
  const dir = cacheDir();
  try {
    const a = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(4, 'model-a'),
      cacheDir: dir,
      cacheName: 'c1',
    });
    await a.embed(['alpha'], { role: 'document' });
    a.flush();

    // 同目录、同维度、不同模型：若键不含模型身份，这里会静默返回 model-a 的向量。
    const innerB = new FakeEmbedding(4, 'model-b');
    const b = new DiskCachedEmbeddingAdapter({ inner: innerB, cacheDir: dir, cacheName: 'c1' });
    await b.embed(['alpha'], { role: 'document' });
    assert.strictEqual(innerB.calls, 1, '换模型必须回源编码');
    assert.strictEqual(b.stats().hits, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 缓存文件被截断（行数与向量数不符）⇒ 整份拒用（fail-closed 冷启动）', async () => {
  const dir = cacheDir();
  try {
    // 手写一份「3 个键但只有 1 行向量」的损坏缓存（dim=2 ⇒ 每行 8 字节）。
    writeFileSync(join(dir, 'c1.keys'), 'k1\nk2\nk3\n', 'utf8');
    writeFileSync(join(dir, 'c1.f32'), Buffer.alloc(2 * 4));
    const inner = new FakeEmbedding(2, 'fake-model');
    const adapter = new DiskCachedEmbeddingAdapter({ inner, cacheDir: dir, cacheName: 'c1' });
    // 行数不一致 ⇒ 行序不可信，整份拒用（不再「取 min 行」把 k1 的向量错配给别的键）。
    assert.strictEqual(adapter.stats().entries, 0);
    await adapter.embed(['x'], { role: 'document' });
    // 'x' 的键与 k1/k2/k3 都不同 ⇒ 必然回源，且不抛错。
    assert.strictEqual(inner.calls, 1);
    assert.strictEqual(adapter.stats().entries, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: keys 行序被改 ⇒ keys 摘要不符，整份拒用（绝不按错误行序复用）', async () => {
  const dir = cacheDir();
  try {
    const writer = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(2, 'fake-model'),
      cacheDir: dir,
      cacheName: 'order',
    });
    await writer.embed(['alpha', 'beta'], { role: 'document' });
    assert.strictEqual(writer.flush(), true);

    // 篡改 keys 的行序（向量文件不动）：摘要必须失配。
    const keysPath = join(dir, 'order.keys');
    const rows = readFileSync(keysPath, 'utf8').split('\n').filter((line) => line !== '');
    writeFileSync(keysPath, `${rows.reverse().join('\n')}\n`, 'utf8');

    const inner = new FakeEmbedding(2, 'fake-model');
    const reader = new DiskCachedEmbeddingAdapter({ inner, cacheDir: dir, cacheName: 'order' });
    assert.strictEqual(reader.stats().entries, 0, '行序不一致必须整体拒用');
    await reader.embed(['alpha'], { role: 'document' });
    assert.strictEqual(inner.calls, 1, '拒用后回源编码');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: f32 被撕裂（少一个字节）⇒ 载荷字节数不符，整份拒用', async () => {
  const dir = cacheDir();
  try {
    const writer = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(4, 'fake-model'),
      cacheDir: dir,
      cacheName: 'torn',
    });
    await writer.embed(['alpha'], { role: 'document' });
    assert.strictEqual(writer.flush(), true);

    const vectorsPath = join(dir, 'torn.f32');
    const bytes = readFileSync(vectorsPath);
    writeFileSync(vectorsPath, bytes.subarray(0, bytes.byteLength - 1));

    const reader = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(4, 'fake-model'),
      cacheDir: dir,
      cacheName: 'torn',
    });
    assert.strictEqual(reader.stats().entries, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 落盘是原子写（无 .tmp 残留），新实例可完整载入', async () => {
  const dir = cacheDir();
  try {
    const writer = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(2, 'fake-model'),
      cacheDir: dir,
      cacheName: 'atomic',
      flushThreshold: 1,
    });
    await writer.embed(['alpha', 'beta'], { role: 'document' });
    writer.flush();
    assert.deepEqual(
      readdirSync(dir).filter((name) => name.endsWith('.tmp')),
      [],
      '写入后不得遗留临时文件',
    );

    const reader = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(2, 'fake-model'),
      cacheDir: dir,
      cacheName: 'atomic',
    });
    assert.strictEqual(reader.stats().entries, 2);
    assert.deepEqual(await reader.embed(['alpha'], { role: 'document' }), [[5, 5]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 不传 cacheDir ⇒ 纯内存缓存，不落盘且仍复用（诚实降级）', async () => {
  const dir = cacheDir();
  try {
    const inner = new FakeEmbedding();
    const adapter = new DiskCachedEmbeddingAdapter({ inner, cacheName: 'c1' });
    await adapter.embed(['alpha'], { role: 'document' });
    await adapter.embed(['alpha'], { role: 'document' });
    assert.strictEqual(inner.calls, 1, '同实例内仍应命中内存缓存');
    assert.strictEqual(adapter.stats().persistent, false);
    assert.strictEqual(adapter.flush(), false);
    assert.strictEqual(existsSync(join(dir, 'c1.keys')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 缓存目录不可写 ⇒ 不抛错、继续纯内存运行（缓存绝不变故障）', async () => {
  // 用一个「父路径是文件」的伪目录：mkdirSync 必然失败（ENOTDIR/EEXIST）。
  const dir = cacheDir();
  try {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not a directory', 'utf8');
    const inner = new FakeEmbedding();
    const adapter = new DiskCachedEmbeddingAdapter({
      inner,
      cacheDir: join(blocker, 'nested'),
      cacheName: 'c1',
    });
    const out = await adapter.embed(['alpha'], { role: 'document' });
    assert.deepEqual(out, [[5, 5, 5, 5]]);
    // flush 失败必须返回 false 而不是抛（否则一次磁盘问题会连累整个嵌入调用）。
    assert.strictEqual(adapter.flush(), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DiskCachedEmbeddingAdapter: 空输入不触发任何编码，返回空数组', async () => {
  const inner = new FakeEmbedding();
  const adapter = new DiskCachedEmbeddingAdapter({ inner, cacheDir: undefined });
  assert.deepEqual(await adapter.embed([]), []);
  assert.strictEqual(inner.calls, 0);
});

test('DiskCachedEmbeddingAdapter: 内存镜像超预算 ⇒ 淘汰最旧一半，最新向量仍命中（M90 保留窗）', async () => {
  const inner = new FakeEmbedding();
  // dim=4 ⇒ 每行 16 字节；预算 160 字节 = 10 行。
  const adapter = new DiskCachedEmbeddingAdapter({ inner, maxMemoryBytes: 160 });
  const texts = Array.from({ length: 20 }, (_v, i) => `text-${String(i)}`);
  await adapter.embed(texts, { role: 'document' });
  assert.ok(adapter.stats().entries <= 10, `条目必须收进保留窗（实测 ${String(adapter.stats().entries)}）`);
  // 最旧的被淘汰：再次请求 text-0 必须回源（inner.calls 增加）。
  const callsBefore = inner.calls;
  await adapter.embed(['text-0'], { role: 'document' });
  assert.ok(inner.calls > callsBefore, '被淘汰的最旧行必须回源重编码');
  // 最新的仍在窗口内：text-19 命中。
  const callsMid = inner.calls;
  await adapter.embed(['text-19'], { role: 'document' });
  assert.strictEqual(inner.calls, callsMid, '最新保留窗内的行必须命中');
});

test('DiskCachedEmbeddingAdapter: 重启加载超预算文件 ⇒ 构造尾部即收进保留窗（M92 二轮 P2-3）', async () => {
  const dir = cacheDir();
  try {
    // 第一实例用无上界预算写 20 行并落盘（模拟 alpha.24 时代的大缓存文件）。
    const writer = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(),
      cacheDir: dir,
      cacheName: 'c-load',
      maxMemoryBytes: 0,
    });
    const texts = Array.from({ length: 20 }, (_v, i) => `load-${String(i)}`);
    await writer.embed(texts, { role: 'document' });
    writer.flush();
    // 第二实例小预算加载：构造尾部必须已压缩（entries ≤ 10 行窗）。
    const reader = new DiskCachedEmbeddingAdapter({
      inner: new FakeEmbedding(),
      cacheDir: dir,
      cacheName: 'c-load',
      maxMemoryBytes: 160,
    });
    assert.ok(
      reader.stats().entries <= 10,
      `加载后必须立即收进预算窗（实测 ${String(reader.stats().entries)}）`,
    );
    assert.deepEqual(
      await reader.embed(['load-19'], { role: 'document' }),
      [[7, 7, 7, 7]],
      '保留窗内最新向量仍命中',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
