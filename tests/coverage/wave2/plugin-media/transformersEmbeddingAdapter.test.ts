/**
 * Wave2 / embedding：`TransformersEmbeddingAdapter` 的可注入面。
 *
 * 判据口径：只用假 loader + 假 pipeline，**不加载 @huggingface/transformers、不下载模型**。
 * 覆盖模型解析、懒加载接缝（镜像/缓存目录必须写进 env）、失败清缓存重试、预热冷热两态、
 * e5 前缀注入、远端 host 归一化与环境变量解析。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  DEFAULT_EMBEDDING_DIM,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_EMBEDDING_PRESET,
  MODEL_PRESETS,
  TransformersEmbeddingAdapter,
} from '../../../../src/kernel/adapters/embedding/transformersEmbeddingAdapter.ts';
import type { TransformersModuleLike } from '../../../../src/kernel/adapters/embedding/transformersEmbeddingAdapter.ts';

interface FakePipelineCall {
  readonly texts: readonly string[];
  readonly options: Record<string, unknown>;
}

class FakeModule {
  public readonly env = { remoteHost: 'https://default.invalid/', cacheDir: '/default-cache' };
  public readonly pipelineCalls: (readonly unknown[])[] = [];
  public readonly calls: FakePipelineCall[] = [];

  public readonly pipeline = async (
    task: string,
    model: string,
    opts: Record<string, unknown>,
  ): Promise<unknown> => {
    this.pipelineCalls.push([task, model, opts]);
    return async (
      texts: readonly string[],
      options: Record<string, unknown>,
    ): Promise<unknown> => {
      this.calls.push({ texts, options });
      return { dims: [texts.length, 3], tolist: () => texts.map(() => [1, 2, 3]) };
    };
  };
}

const fakeLoader = (mod: FakeModule) =>
  async (): Promise<TransformersModuleLike> => mod as unknown as TransformersModuleLike;

test('构造：默认预设 = minilm，modelId/dim 与单一事实源一致', () => {
  const adapter = new TransformersEmbeddingAdapter();
  assert.equal(adapter.modelId, DEFAULT_EMBEDDING_MODEL);
  assert.equal(adapter.dim, MODEL_PRESETS[DEFAULT_EMBEDDING_PRESET].dim);
  assert.equal(adapter.remoteHostUsed, undefined);
  assert.deepEqual(TransformersEmbeddingAdapter.listModelPresets(), [
    'minilm',
    'e5-small-v2',
    'e5-base-v2',
    'e5-large-v2',
    'gte-large',
    'jina-base-code',
  ]);
});

test('构造：未知预设 fail-closed 抛错并列出可选值', () => {
  assert.throws(
    () => new TransformersEmbeddingAdapter({ preset: 'nope' as never }),
    /未知嵌入预设 "nope"；可选：minilm, e5-small-v2/u,
  );
});

test('构造：自定义 model 优先于 preset，dim 缺省回落到保守值', () => {
  const adapter = new TransformersEmbeddingAdapter({
    preset: 'e5-small-v2',
    model: 'custom/model',
  });
  assert.equal(adapter.modelId, 'custom/model');
  assert.equal(adapter.dim, DEFAULT_EMBEDDING_DIM);
  const explicit = new TransformersEmbeddingAdapter({ model: 'custom/model', dim: 7 });
  assert.equal(explicit.dim, 7);
});

test('embed：e5 预设按 role 注入 query/passage 前缀，默认 document + normalize', async () => {
  const mod = new FakeModule();
  const adapter = new TransformersEmbeddingAdapter({
    preset: 'e5-small-v2',
    device: 'wasm',
    dtype: 'fp32',
    loader: fakeLoader(mod),
  });
  const documents = await adapter.embed(['a', 'b']);
  assert.deepEqual(documents, [
    [1, 2, 3],
    [1, 2, 3],
  ]);
  assert.deepEqual(mod.calls[0]?.texts, ['passage: a', 'passage: b']);
  assert.deepEqual(mod.calls[0]?.options, { pooling: 'mean', normalize: true });

  await adapter.embed(['q'], { role: 'query', normalize: false });
  assert.deepEqual(mod.calls[1]?.texts, ['query: q']);
  assert.deepEqual(mod.calls[1]?.options, { pooling: 'mean', normalize: false });
});

test('embed：非 e5 预设不注入前缀，pipeline 只建一次（复用同一实例）', async () => {
  const mod = new FakeModule();
  const adapter = new TransformersEmbeddingAdapter({ loader: fakeLoader(mod) });
  await adapter.embed(['x']);
  await adapter.embed(['y']);
  assert.deepEqual(mod.calls[0]?.texts, ['x']);
  assert.deepEqual(mod.calls[1]?.texts, ['y']);
  assert.equal(mod.pipelineCalls.length, 1);
  assert.deepEqual(mod.pipelineCalls[0], [
    'feature-extraction',
    DEFAULT_EMBEDDING_MODEL,
    { device: 'cpu', dtype: 'q8', local_files_only: false },
  ]);
});

test('懒加载：remoteHost 与 cacheDir 必须在创建 pipeline 之前写入 env，并同时传 cache_dir', async () => {
  const mod = new FakeModule();
  const adapter = new TransformersEmbeddingAdapter({
    cacheDir: 'D:/cache',
    localFilesOnly: true,
    remoteHost: ' https://hf-mirror.com ',
    loader: fakeLoader(mod),
  });
  assert.equal(adapter.remoteHostUsed, 'https://hf-mirror.com/');
  await adapter.embed(['x']);
  assert.equal(mod.env.remoteHost, 'https://hf-mirror.com/');
  assert.equal(mod.env.cacheDir, 'D:/cache');
  assert.deepEqual(mod.pipelineCalls[0], [
    'feature-extraction',
    DEFAULT_EMBEDDING_MODEL,
    { device: 'cpu', dtype: 'q8', cache_dir: 'D:/cache', local_files_only: true },
  ]);
});

test('懒加载失败：清空缓存，下一次调用重新尝试（可恢复）', async () => {
  let attempts = 0;
  const loader = async (): Promise<TransformersModuleLike> => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error('network down');
    }
    return new FakeModule() as unknown as TransformersModuleLike;
  };
  const adapter = new TransformersEmbeddingAdapter({ loader });
  await assert.rejects(() => adapter.embed(['x']), /network down/u);
  const vectors = await adapter.embed(['x']);
  assert.deepEqual(vectors, [[1, 2, 3]]);
  assert.equal(attempts, 2);
});

test('preload：冷启动 built=true 并记录；已热时 built=false 且不再建 pipeline', async () => {
  const mod = new FakeModule();
  const adapter = new TransformersEmbeddingAdapter({ loader: fakeLoader(mod) });
  const cold = await adapter.preload();
  assert.equal(cold.ok, true);
  assert.equal(cold.built, true);
  assert.equal(typeof cold.ms, 'number');
  const hot = await adapter.preload();
  assert.equal(hot.ok, true);
  assert.equal(hot.built, false);
  assert.equal(mod.pipelineCalls.length, 1);
});

test('preload：加载失败返回 ok:false + error 文本（不抛出）', async () => {
  const adapter = new TransformersEmbeddingAdapter({
    loader: async () => {
      throw new Error('no weights');
    },
  });
  const outcome = await adapter.preload();
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error, 'no weights');
  assert.equal(outcome.built, true);
  // 失败会清空 pipelinePromise（可恢复语义）⇒ 第二次仍是「冷启动」。
  const second = await adapter.preload();
  assert.equal(second.ok, false);
  assert.equal(second.built, true);
});

test('withPrefix：none 原样返回同一数组；e5 两种 role 分别注入', () => {
  const texts = ['t'] as const;
  assert.equal(TransformersEmbeddingAdapter.withPrefix(texts, 'none', 'query'), texts);
  assert.deepEqual(TransformersEmbeddingAdapter.withPrefix(texts, 'e5', 'query'), ['query: t']);
  assert.deepEqual(TransformersEmbeddingAdapter.withPrefix(texts, 'e5', 'document'), [
    'passage: t',
  ]);
});

test('normalizeRemoteHost：空/空白 → undefined；缺尾斜杠补齐；已有斜杠保持', () => {
  assert.equal(TransformersEmbeddingAdapter.normalizeRemoteHost(undefined), undefined);
  assert.equal(TransformersEmbeddingAdapter.normalizeRemoteHost('   '), undefined);
  assert.equal(
    TransformersEmbeddingAdapter.normalizeRemoteHost('https://hf-mirror.com'),
    'https://hf-mirror.com/',
  );
  assert.equal(
    TransformersEmbeddingAdapter.normalizeRemoteHost('https://hf-mirror.com/'),
    'https://hf-mirror.com/',
  );
});

test('resolveRemoteHostFromEnv：ATTESTKERN 优先、HF 回落、皆空 undefined', () => {
  assert.equal(
    TransformersEmbeddingAdapter.resolveRemoteHostFromEnv({
      ATTESTKERN_HF_ENDPOINT: 'https://a.example',
      HF_ENDPOINT: 'https://b.example',
    }),
    'https://a.example/',
  );
  assert.equal(
    TransformersEmbeddingAdapter.resolveRemoteHostFromEnv({ HF_ENDPOINT: 'https://b.example/' }),
    'https://b.example/',
  );
  assert.equal(TransformersEmbeddingAdapter.resolveRemoteHostFromEnv({}), undefined);
});

test('shouldPreloadEmbedding：仅显式 "1" 为 true', () => {
  assert.equal(TransformersEmbeddingAdapter.shouldPreloadEmbedding({ ATTESTKERN_EMBED_PRELOAD: '1' }), true);
  assert.equal(TransformersEmbeddingAdapter.shouldPreloadEmbedding({ ATTESTKERN_EMBED_PRELOAD: '0' }), false);
  assert.equal(TransformersEmbeddingAdapter.shouldPreloadEmbedding({}), false);
});

