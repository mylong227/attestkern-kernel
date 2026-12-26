/**
 * wave6 / cov-v：嵌入磁盘缓存、BM25、工具索引、资产包编解码。
 *
 * 全部纯内存或 `attestkern-cov-v-` 临时目录；不触网、不起网络进程。asset 包用仓内 `Zip` 造字节。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, expectTypeOf } from 'vitest';

import { DiskCachedEmbeddingAdapter } from '../../../../src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts';
import { Ed25519AgentIdentity } from '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { ASSET_PACK_ENTRY, AssetPackCodec } from '../../../../src/kernel/asset/assetPackCodec.ts';
import { Zip } from '../../../../src/kernel/plugin/zip.ts';
import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';
import { ToolIndex } from '../../../../src/kernel/search/toolIndex.ts';
import type { AssetPackManifest } from '../../../../src/contracts/ports/asset/assetPack/assetPackManifest.ts';
import type { Embedding } from '../../../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';
import type { EmbedOptions } from '../../../../src/contracts/ports/model/embedding/embedOptions.ts';
import type { EmbeddingPreloadOutcome } from '../../../../src/contracts/ports/model/embedding/embeddingPreloadOutcome.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-v-embed-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 确定性假嵌入端口；`vectorLength` 可短于维度以验证补零。 */
class FakeEmbedding implements EmbeddingPort {
  public readonly dim: number;
  public calls = 0;
  public readonly vectorLength: number;
  public readonly modelId: string | undefined;

  public constructor(dim = 4, vectorLength = dim, modelId: string | undefined = 'fake-model') {
    this.dim = dim;
    this.vectorLength = vectorLength;
    this.modelId = modelId;
  }

  public async embed(texts: readonly string[], _opts?: EmbedOptions): Promise<readonly Embedding[]> {
    this.calls += 1;
    return texts.map((text) => new Array<number>(this.vectorLength).fill(text.length));
  }
}

/** 只实现 `dim` 的假端口（无 modelId ⇒ 走 `unknown-<dim>` 回落）。 */
class BareEmbedding implements EmbeddingPort {
  public readonly dim = 2;
  public calls = 0;

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    this.calls += 1;
    return texts.map(() => [1, 1]);
  }
}

/** 返回短数组（内层少给向量）的假端口。 */
class ShortEmbedding implements EmbeddingPort {
  public readonly dim = 3;

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    return texts.length === 0 ? [] : [[9, 9, 9]];
  }
}

/** 带 preload 的假端口。 */
class PreloadingEmbedding implements EmbeddingPort {
  public readonly dim = 2;

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    return texts.map(() => [1, 1]);
  }

  public async preload(): Promise<EmbeddingPreloadOutcome> {
    return { ok: true, ms: 7, built: true };
  }
}

test('DiskCachedEmbeddingAdapter：空 cacheDir + 缺省 cacheName + 缺省 role/normalize', async () => {
  const inner = new FakeEmbedding();
  const adapter = new DiskCachedEmbeddingAdapter({ inner, cacheDir: '   ' });
  assert.equal(adapter.stats().persistent, false);
  const first = await adapter.embed(['alpha']);
  const second = await adapter.embed(['alpha']);
  assert.deepEqual(second, first);
  assert.equal(inner.calls, 1, '缺省 role=document 时同实例内应命中内存');
  assert.equal(adapter.stats().entries, 1);
});

test('DiskCachedEmbeddingAdapter：缓存键文件不可读 ⇒ 空缓存起步（不抛）', () => {
  const dir = makeTempDir();
  mkdirSync(join(dir, 'c1.keys'));
  writeFileSync(join(dir, 'c1.f32'), Buffer.alloc(0));
  const adapter = new DiskCachedEmbeddingAdapter({
    inner: new FakeEmbedding(2),
    cacheDir: dir,
    cacheName: 'c1',
  });
  assert.equal(adapter.stats().entries, 0);
  assert.equal(adapter.stats().persistent, true);
});

test('DiskCachedEmbeddingAdapter：超过 1024 行时倍增扩容（while 分支）', async () => {
  const inner = new FakeEmbedding(2);
  const adapter = new DiskCachedEmbeddingAdapter({ inner, maxMemoryBytes: 0 });
  const texts = Array.from({ length: 1_100 }, (_unused, index) => `grow-${String(index)}`);
  await adapter.embed(texts, { role: 'document' });
  assert.equal(adapter.stats().entries, 1_100);
  const before = inner.calls;
  await adapter.embed(['grow-1099'], { role: 'document' });
  assert.equal(inner.calls, before, '扩容后仍应命中');
});

test('DiskCachedEmbeddingAdapter：保留窗压到 1 行时 drop<=0 直接返回', async () => {
  const inner = new FakeEmbedding(2);
  const adapter = new DiskCachedEmbeddingAdapter({
    inner,
    maxMemoryBytes: 8,
    flushThreshold: 1,
  });
  await adapter.embed(['one', 'two'], { role: 'document' });
  assert.ok(adapter.stats().entries >= 1);
});

test('DiskCachedEmbeddingAdapter：内层返回短数组/短向量 ⇒ 未回源槽位补零，短向量补 0', async () => {
  const short = new ShortEmbedding();
  const adapter = new DiskCachedEmbeddingAdapter({ inner: short, flushThreshold: 10 });
  const vectors = await adapter.embed(['a', 'b'], { role: 'document' });
  assert.deepEqual(vectors[0], [9, 9, 9]);
  // 源码缺陷（只报告）：`out` 是 `new Array(n)` 稀疏数组，`.map` 跳过空洞 ⇒
  // 内层少给向量的槽位必须补成零向量（不得留空洞，JSON 序列化不得变 null）。 null）。
  assert.equal(vectors.length, 2);
  assert.equal(1 in vectors, true, '未回源槽位必须补零（不得是空洞）');
  assert.equal(adapter.stats().misses, 1);

  const truncated = new FakeEmbedding(3, 1, 'truncated');
  const shortVector = new DiskCachedEmbeddingAdapter({ inner: truncated });
  assert.deepEqual(await shortVector.embed(['abc'], { role: 'document' }), [[3]]);
  // 第二次命中内存缓存：读回时按维度补 0（存储侧不丢维度）。
  assert.deepEqual(await shortVector.embed(['abc'], { role: 'document' }), [[3, 0, 0]]);
});

test('DiskCachedEmbeddingAdapter：脏条目到阈值即自动落盘', async () => {
  const dir = makeTempDir();
  const adapter = new DiskCachedEmbeddingAdapter({
    inner: new FakeEmbedding(2),
    cacheDir: dir,
    cacheName: 'auto',
    flushThreshold: 2,
  });
  await adapter.embed(['a', 'b'], { role: 'document' });
  assert.equal(adapter.stats().pending, 0, '达到阈值应自动 flush');
  assert.equal(existsSync(join(dir, 'auto.keys')), true);
  assert.equal(existsSync(join(dir, 'auto.f32')), true);
  assert.equal(adapter.flush(), false);
});

test('DiskCachedEmbeddingAdapter：preload 透传与缺省结论', async () => {
  const plain = new DiskCachedEmbeddingAdapter({ inner: new FakeEmbedding() });
  assert.deepEqual(await plain.preload(), { ok: true, ms: 0, built: false });
  const withPreload = new DiskCachedEmbeddingAdapter({ inner: new PreloadingEmbedding() });
  assert.deepEqual(await withPreload.preload(), { ok: true, ms: 7, built: true });
});

test('DiskCachedEmbeddingAdapter：内层无 modelId ⇒ unknown-<dim> 键，跨实例仍命中', async () => {
  const dir = makeTempDir();
  const firstInner = new BareEmbedding();
  const writer = new DiskCachedEmbeddingAdapter({
    inner: firstInner,
    cacheDir: dir,
    cacheName: 'bare',
  });
  await writer.embed(['x'], { role: 'document' });
  assert.equal(writer.flush(), true);

  const secondInner = new BareEmbedding();
  const reader = new DiskCachedEmbeddingAdapter({
    inner: secondInner,
    cacheDir: dir,
    cacheName: 'bare',
  });
  assert.equal(reader.stats().entries, 1);
  assert.deepEqual(await reader.embed(['x'], { role: 'document' }), [[1, 1]]);
  assert.equal(secondInner.calls, 0);
});

test('Bm25Index：setDocument 越界抛错 / 追加槽位 / 计数 getter', () => {
  const index = new Bm25Index();
  assert.throws(() => index.setDocument(-1, ['a']), /槽位越界/u);
  assert.throws(() => index.setDocument(1.5, ['a']), /槽位越界/u);
  assert.throws(() => index.setDocument(1, ['a']), /槽位越界/u);
  index.setDocument(0, ['alpha', 'beta']);
  assert.equal(index.documentCount, 1);
  assert.equal(index.slotCount, 1);
  index.setDocument(1, ['gamma']);
  assert.equal(index.documentCount, 2);
  assert.equal(index.tokenCount, 3);
});

test('Bm25Index：替换后旧词项 df 清空 ⇒ idf 回落 0；空索引 idf=0', () => {
  const empty = new Bm25Index();
  assert.equal(empty.idf('anything'), 0);
  const index = new Bm25Index();
  index.addDocument(['alpha']);
  index.addDocument(['beta', 'beta']);
  assert.ok(index.idf('alpha') > 0);
  assert.equal(index.idf('never-seen'), 0);
  index.setDocument(0, ['gamma']);
  assert.equal(index.documentFrequencyOf('alpha'), 0);
  assert.equal(index.idf('alpha'), 0, '词表保留但 df 已删除');
});

test('Bm25Index：search 覆盖未收录词 / limit<=0 / 无命中文档的 0 分分支', () => {
  const index = new Bm25Index();
  assert.deepEqual(index.search(['anything'], 10), []);
  index.addDocuments([['alpha'], ['beta', 'beta']]);
  assert.deepEqual(index.search(['missing-term'], 10), []);
  assert.deepEqual(index.search(['alpha'], 0), []);
  const hits = index.search(['alpha'], 10);
  assert.equal(hits.length, 1, '只有含 alpha 的文档得分 > 0');
  assert.equal(hits[0]?.id, 0);
  const both = index.search(['alpha', 'beta'], 10);
  assert.equal(both.length, 2);
});

test('Bm25Index：tokenize 的单字母/蛇形/CJK 分支与扩展分词两口径', () => {
  assert.deepEqual(Bm25Index.tokenize('a read_file'), ['read_file', 'read', 'file']);
  const cjk = Bm25Index.tokenize('读取文件');
  assert.ok(cjk.includes('读'));
  assert.ok(cjk.includes('读取'));
  const single = Bm25Index.tokenize('x');
  assert.deepEqual(single, []);

  const deduped = Bm25Index.tokenizeExpanded('registerTool read_file');
  assert.ok(deduped.includes('register'));
  assert.ok(deduped.includes('tool'));
  const counted = Bm25Index.tokenizeExpandedCounted('alpha alpha 读取');
  assert.equal(counted.filter((token) => token === 'alpha').length, 2);
  assert.ok(counted.includes('读'));
});

test('Bm25Index：splitCamel / morphVariants 的边界分支', () => {
  assert.deepEqual(Bm25Index.splitCamel('registerTool'), ['register', 'tool']);
  assert.deepEqual(Bm25Index.splitCamel('HTTPServer'), ['http', 'server']);
  assert.deepEqual(Bm25Index.splitCamel('HTTP'), ['http']);
  assert.deepEqual(Bm25Index.splitCamel(''), []);
  assert.deepEqual(Bm25Index.splitCamel('X'), []);
  assert.deepEqual(Bm25Index.splitCamel('aBc'), ['bc']);
  assert.deepEqual(Bm25Index.morphVariants('ab'), ['ab']);
  const variants = Bm25Index.morphVariants('registration');
  assert.ok(variants.includes('registr'));
  const withRule = Bm25Index.morphVariants('spilled');
  assert.ok(withRule.includes('spill'));
});

test('ToolIndex：size getter / 参数值非对象跳过 / 空查询与负 limit', () => {
  const tools: ToolDefinition[] = [
    {
      name: 'read_file',
      description: 'read file content',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'target path' },
          weird: null,
        },
      },
    },
  ];
  const index = new ToolIndex(tools);
  assert.equal(index.size, 1);
  assert.deepEqual(index.search('   ', 5), []);
  assert.deepEqual(index.search('read', 0), []);
  assert.equal(index.search('read file', 5)[0]?.name, 'read_file');
  index.reindex([...tools, { ...tools[0]!, name: 'write_file' }]);
  assert.equal(index.size, 2);
  assert.equal(index.search('write', 5)[0]?.name, 'write_file');
});

const manifestOf = (identity: Ed25519AgentIdentity): AssetPackManifest => ({
  format: 'attestkern-asset-pack',
  version: 1,
  name: 'pack',
  publisher: { runtimeId: identity.runtimeId(), publicKeySsh: identity.publicKeySsh() },
  issuedAt: '2026-12-06T00:00:00.000Z',
  assets: [{ schemaKind: 'demo-op', name: 'op', asset: { name: 'op' } }],
});

const zipOfJson = (value: unknown): Buffer =>
  Zip.zipStore([{ name: ASSET_PACK_ENTRY, data: Buffer.from(JSON.stringify(value), 'utf8') }]);

test('AssetPackCodec：公钥格式非法 ⇒ ok:false（不进入验签）', () => {
  const identity = new Ed25519AgentIdentity();
  const signed = AssetPackCodec.sign(manifestOf(identity), identity);
  const broken: AssetPackManifest = {
    ...signed,
    publisher: { runtimeId: signed.publisher.runtimeId, publicKeySsh: 'not-an-ssh-key' },
  };
  const verdict = AssetPackCodec.verify(broken);
  assert.equal(verdict.ok, false);
  if (!verdict.ok) assert.match(verdict.reason, /公钥/u);
});

test('AssetPackCodec：decode 对坏 JSON / 非对象 / 各字段缺失逐项 fail-closed', () => {
  assert.throws(
    () => AssetPackCodec.decode(Zip.zipStore([{ name: ASSET_PACK_ENTRY, data: Buffer.from('not-json') }])),
    /JSON 非法/u,
  );
  const base = {
    format: 'attestkern-asset-pack',
    version: 1,
    name: 'pack',
    publisher: { runtimeId: 'r', publicKeySsh: 'ssh-ed25519 AAAA' },
    issuedAt: '2026-12-06T00:00:00.000Z',
    assets: [],
  };
  assert.throws(() => AssetPackCodec.decode(zipOfJson(null)), /必须是对象/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson(42)), /必须是对象/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, format: 'other' })), /format 非法/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, version: 2 })), /version 非法/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, name: '   ' })), /缺 name/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, publisher: null })), /缺 publisher/u);
  assert.throws(
    () => AssetPackCodec.decode(zipOfJson({ ...base, publisher: { runtimeId: 'r' } })),
    /缺 publisher/u,
  );
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, issuedAt: 1 })), /缺 issuedAt/u);
  assert.throws(() => AssetPackCodec.decode(zipOfJson({ ...base, assets: {} })), /缺 assets/u);
  const decoded = AssetPackCodec.decode(zipOfJson(base));
  assert.equal(decoded.name, 'pack');
});

test('AssetPackCodec：签名包往返保留清单并通过校验', () => {
  expectTypeOf(AssetPackCodec).not.toExtend<new () => object>();
  const identity = new Ed25519AgentIdentity();
  const signed = AssetPackCodec.sign(manifestOf(identity), identity);
  const decoded = AssetPackCodec.decode(AssetPackCodec.encode(signed));
  assert.deepEqual(decoded, signed);
  assert.equal(AssetPackCodec.verify(decoded).ok, true);
});
