/**
 * 覆盖补测：`src/kernel/config/embeddingStackAssembly.ts`（语义嵌入栈装配）。
 *
 * 既有 `semanticRecallConfig.test.ts` 只覆盖 `off` 零构造；本文件用**模块桩**在不下载模型的前提下
 * 覆盖其余全部分支：env 别名开启、模型缓存目录 / 离线 / 远端源注入、预热触发、
 * 构造失败降档、向量缓存目录（显式覆盖 / 空白回落 / 创建失败 / 包根定位失败）与
 * 纯内存退化路径。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

/** 桩状态：模块工厂在 hoist 阶段只能引用此对象。 */
const state = vi.hoisted(() => ({
  throwOnConstruct: false,
  preloadRequested: false,
  preloadCalls: 0,
  remoteHost: undefined as string | undefined,
  locateThrows: false,
  packageRoot: '',
  lastOptions: undefined as unknown,
}));

vi.mock('../../../../src/kernel/util/packageRootLocator.ts', () => ({
  PackageRootLocator: class {
    public locate(): string {
      if (state.locateThrows) throw new Error('layout broken');
      return state.packageRoot;
    }
  },
}));

vi.mock('../../../../src/kernel/util/builtinDefaults.ts', () => ({
  // 2026-12-12 CR P2-9：段校验器改走 `ConfigSectionGuard.loadDefaults`（内部用该单例）。
  builtinDefaults: {
    json: (name: string): unknown => {
      switch (name) {
        case 'kernel/semantic-recall':
          return { mode: 'off' };
        case 'kernel/context-policy':
          return { degradeLadder: { shapersAggressive: false, compactionForce: false } };
        case 'kernel/retrieval-context':
          return { mode: 'off', maxSnippets: 4, maxTokens: 600, rewriter: 'off', rerank: 'off' };
        case 'kernel/calibratedAutonomy':
          return { alpha: { READ_ONLY: 0.05 }, minCalibration: 30 };
        default:
          return {};
      }
    },
  },
}));

vi.mock('../../../../src/kernel/adapters/embedding/transformersEmbeddingAdapter.ts', () => ({
  TransformersEmbeddingAdapter: class {
    public readonly dim = 384;

    public constructor(options: unknown) {
      state.lastOptions = options;
      if (state.throwOnConstruct) throw new Error('construct exploded');
    }

    public async preload(): Promise<{ ok: boolean; ms: number; built: boolean }> {
      state.preloadCalls += 1;
      return { ok: true, ms: 0, built: true };
    }

    public static shouldPreloadEmbedding(): boolean {
      return state.preloadRequested;
    }

    public static resolveRemoteHostFromEnv(): string | undefined {
      return state.remoteHost;
    }
  },
}));

import { embeddingStackAssembly } from '../../../../src/kernel/config/embeddingStackAssembly.ts';
import { DiskCachedEmbeddingAdapter } from '../../../../src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts';

/** 涉及的环境变量（每个用例后恢复）。 */
const ENV_KEYS = [
  'ATTESTKERN_SEMANTIC_RECALL',
  'ATTESTKERN_VEC_CACHE',
  'ATTESTKERN_EMBEDDING_CACHE_DIR',
  'ATTESTKERN_EMBEDDING_OFFLINE',
  'ATTESTKERN_EMBED_PRELOAD',
] as const;

const savedEnv = new Map<string, string | undefined>();

const captureEnv = (): void => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
};

/** 恢复环境与桩状态，并清理临时目录。 */
const reset = (): void => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  state.throwOnConstruct = false;
  state.preloadRequested = false;
  state.preloadCalls = 0;
  state.remoteHost = undefined;
  state.locateThrows = false;
  state.packageRoot = '';
  state.lastOptions = undefined;
};

afterEach(reset);

/** 建临时目录。 */
const tempDir = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cov-o-'));

test('未请求语义召回 ⇒ 零构造（显式 off 与缺省两种）', () => {
  captureEnv();
  assert.equal(embeddingStackAssembly.buildEmbeddingPort(), undefined);
  assert.equal(embeddingStackAssembly.buildEmbeddingPort({ mode: 'off' }), undefined);
  assert.equal(state.lastOptions, undefined);
});

test('独立装配使用传入的启动环境，召回开关与缓存目录不受当前进程或其他实例影响', () => {
  captureEnv();
  const base = tempDir();
  try {
    const env = Object.freeze({
      ATTESTKERN_SEMANTIC_RECALL: '1', ATTESTKERN_EMBEDDING_OFFLINE: '1',
      ATTESTKERN_VEC_CACHE: join(base, 'vec'), ATTESTKERN_EMBEDDING_CACHE_DIR: join(base, 'model'),
    });
    const enabled = embeddingStackAssembly.assemble({}, env);
    assert.equal(enabled.semanticRecall.mode, 'on');
    assert.ok(enabled.embedding instanceof DiskCachedEmbeddingAdapter);
    assert.deepEqual(state.lastOptions, { cacheDir: join(base, 'model'), localFilesOnly: true, remoteHost: undefined });
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    const disabled = embeddingStackAssembly.assemble(undefined, {});
    assert.equal(disabled.semanticRecall.mode, 'off');
    assert.equal(disabled.embedding, undefined);
    assert.equal(embeddingStackAssembly.assemble({ mode: 'off' }, env).embedding, undefined);
    assert.equal(enabled.semanticRecall.mode, 'on');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('env 别名开启：注入缓存目录 / 离线 / 远端源，并用磁盘缓存包装', () => {
  captureEnv();
  const base = tempDir();
  try {
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    process.env.ATTESTKERN_VEC_CACHE = join(base, 'vec-cache');
    process.env.ATTESTKERN_EMBEDDING_CACHE_DIR = join(base, 'model-cache');
    process.env.ATTESTKERN_EMBEDDING_OFFLINE = '1';
    state.remoteHost = 'https://hf-mirror.example/';
    const port = embeddingStackAssembly.buildEmbeddingPort();
    assert.ok(port instanceof DiskCachedEmbeddingAdapter);
    assert.deepEqual(state.lastOptions, {
      cacheDir: join(base, 'model-cache'),
      localFilesOnly: true,
      remoteHost: 'https://hf-mirror.example/',
    });
    assert.equal(port.dim, 384);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('显式 mode on 优先于 env；未配置 vec 覆盖时用包根 third-party/vec-cache', () => {
  captureEnv();
  const base = tempDir();
  try {
    state.packageRoot = base;
    const port = embeddingStackAssembly.buildEmbeddingPort({ mode: 'on' });
    assert.ok(port instanceof DiskCachedEmbeddingAdapter);
    assert.equal(existsSync(join(base, 'third-party', 'vec-cache')), true);
    assert.equal(existsSync(join(base, 'third-party', 'model-cache')), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('ATTESTKERN_VEC_CACHE 为纯空白 ⇒ 视同未配置，回落包根目录', () => {
  captureEnv();
  const base = tempDir();
  try {
    state.packageRoot = base;
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    process.env.ATTESTKERN_VEC_CACHE = '   ';
    const port = embeddingStackAssembly.buildEmbeddingPort();
    assert.ok(port instanceof DiskCachedEmbeddingAdapter);
    assert.equal(existsSync(join(base, 'third-party', 'vec-cache')), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('ATTESTKERN_VEC_CACHE 不可创建 ⇒ 告警并退化为纯内存缓存（不阻断能力）', () => {
  captureEnv();
  const base = tempDir();
  try {
    const blocker = join(base, 'blocker');
    writeFileSync(blocker, 'x');
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    process.env.ATTESTKERN_VEC_CACHE = join(blocker, 'nested');
    const port = embeddingStackAssembly.buildEmbeddingPort();
    assert.ok(port !== undefined);
    assert.equal(port instanceof DiskCachedEmbeddingAdapter, false, '解析不到可写目录 ⇒ 不包磁盘缓存');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('包根定位失败 ⇒ 模型缓存与向量缓存都回落 undefined（纯内存、不阻断）', () => {
  captureEnv();
  state.locateThrows = true;
  process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
  const port = embeddingStackAssembly.buildEmbeddingPort();
  assert.ok(port !== undefined);
  assert.equal(port instanceof DiskCachedEmbeddingAdapter, false);
  assert.deepEqual(state.lastOptions, {
    cacheDir: undefined,
    localFilesOnly: false,
    remoteHost: undefined,
  });
});

test('ATTESTKERN_EMBED_PRELOAD=1 ⇒ 装配期触发一次预热（不 await 也不阻塞装配）', async () => {
  captureEnv();
  const base = tempDir();
  try {
    process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
    process.env.ATTESTKERN_VEC_CACHE = join(base, 'vec');
    state.preloadRequested = true;
    const port = embeddingStackAssembly.buildEmbeddingPort();
    assert.ok(port !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(state.preloadCalls, 1);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('适配器构造失败 ⇒ 降档为 BM25-only 并返回 undefined（不抛）', () => {
  captureEnv();
  state.throwOnConstruct = true;
  process.env.ATTESTKERN_SEMANTIC_RECALL = '1';
  assert.equal(embeddingStackAssembly.buildEmbeddingPort(), undefined);
  assert.equal(state.preloadCalls, 0);
});
