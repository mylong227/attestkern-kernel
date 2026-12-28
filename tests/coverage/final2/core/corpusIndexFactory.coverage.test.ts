/**
 * 覆盖率补测（final2 / context）：语料缓存的启动配置与索引工厂的 fail-closed 读取。
 *
 * 覆盖目标：
 *  - `ttlMs`：显式 override 优先、env 合法值生效、env 非法值回落默认；
 *  - `contentHashes`：不可读根目录 fail-closed 返回 null；
 *  - `buildFresh` / `buildFreshAsync`：索引失败时返回 null 并带堆栈留痕。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { CorpusIndexFactory } from '../../../../src/kernel/context/corpusIndexFactory.ts';
import { CorpusWalker } from '../../../../src/kernel/context/corpusWalker.ts';
import { CorpusIndexCache } from '../../../../src/kernel/context/corpusIndexCache.ts';
import { DEFAULT_TTL_MS } from '../../../../src/kernel/context/corpusIndexCache/corpusIndexCacheOptions.ts';
import { RepoMapInjectorFactory } from '../../../../src/kernel/composition/repoMapInjectorFactory.ts';
import type { RepoMapContextEnginePort } from '../../../../src/contracts/ports/context/repoMapContextEnginePort.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { AttestError, ErrorCode } from '../../../../src/contracts/errors/attestError.ts';

test('索引 TTL：启动时解析环境值，保持默认、零值、小数和非法回退语义', async () => {
  const engine: RepoMapContextEnginePort = {
    getRepoMapContext: (_root, _q, options) => String(options?.repoMapTtlMs),
    getHybridRepoMapContext: async (_root, _q, _embedding, options) => String(options?.repoMapTtlMs),
    invalidate: () => undefined,
  };
  for (const [raw, expected] of [
    [undefined, DEFAULT_TTL_MS], ['5000', 5000], ['not-a-number', DEFAULT_TTL_MS],
    ['0', 0], ['', 0], ['  ', 0], ['1.5', 1.5], ['-1', DEFAULT_TTL_MS], ['Infinity', DEFAULT_TTL_MS],
  ] as const) {
    const env: NodeJS.ProcessEnv = { [ENV.repoMapTtlMs]: raw };
    const factory = new RepoMapInjectorFactory(env);
    env[ENV.repoMapTtlMs] = '1234';
    const options = { workspaceRoot: 'root', engine };
    const injectors = [
      factory.create(options),
      factory.create({ ...options, budgetDegrade: { shouldDegrade: true } }),
      factory.create({ ...options, embedding: { dim: 2, embed: async () => [] } }),
    ];
    for (const injector of injectors) {
      assert.equal(await injector.build([], '改代码'), String(expected));
    }
  }
});

test('混合检索失败后，普通检索继续使用同一运行实例的 TTL', async () => {
  const factory = new RepoMapInjectorFactory({ [ENV.repoMapTtlMs]: '42' });
  const injector = factory.create({
    workspaceRoot: 'root',
    embedding: { dim: 2, embed: async () => [] },
    engine: {
      getHybridRepoMapContext: async () => {
        throw new AttestError(ErrorCode.INTERNAL_ERROR, 'embedding unavailable');
      },
      getRepoMapContext: (_root, _q, options) => String(options?.repoMapTtlMs),
      invalidate: () => undefined,
    },
  });
  assert.equal(await injector.build([], '改代码'), '42');
});

test('显式 TTL 优先于运行实例配置，0 也生效，后台复核沿用调用方间隔', async () => {
  const root = mkdtempSync(join(tmpdir(), 'corpus-ttl-'));
  const path = join(root, 'a.ts');
  try {
    for (const [override, ttlMs, refreshed] of [
      [1234, 0, false], [0, 5000, true], [undefined, 0, true], [undefined, 5000, false],
    ] as const) {
      const cache = new CorpusIndexCache({
        idleMs: 0, watch: false, ...(override === undefined ? {} : { ttlMs: override }),
      });
      try {
        writeFileSync(path, 'export const a = 1;');
        const original = await cache.getAsync(root);
        assert.ok(original);
        writeFileSync(path, 'export const a = 2;');
        assert.equal(cache.get(root, ttlMs), original);
        await new Promise<void>((resolve) => setImmediate(resolve));
        const current = cache.get(root, 5000);
        assert.equal(current?.fileText.get('a.ts'), refreshed ? 'export const a = 2;' : 'export const a = 1;');
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        cache.dispose();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexFactory.contentHashes：可读目录逐文件哈希，不可读根目录返回 null', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-'));
  const fileAsRoot = join(root, 'not-a-dir.txt');
  try {
    writeFileSync(join(root, 'a.ts'), 'export const A = 1;', 'utf8');
    writeFileSync(fileAsRoot, 'x', 'utf8');
    const factory = new CorpusIndexFactory();
    const hashes = factory.contentHashes(root);
    assert.equal(hashes?.size, 1);
    assert.equal(factory.contentHashes(fileAsRoot), null);
    assert.equal(factory.contentHashes(join(root, 'missing')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexFactory.buildFresh / buildFreshAsync：成功路径返回语料与产物表', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-ok-'));
  try {
    writeFileSync(join(root, 'a.ts'), 'export function alpha(): number {\n  return 1;\n}\n', 'utf8');
    const factory = new CorpusIndexFactory();
    const fresh = factory.buildFresh(root);
    assert.ok(fresh !== null);
    assert.ok(fresh.corpus.files.length > 0);
    const async = await factory.buildFreshAsync(root);
    assert.ok(async !== null);
    assert.ok(async.corpus.files.length > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexFactory：同步和异步遍历遇到非 Error 或缺失堆栈均返回 null', async () => {
  const walker = new CorpusWalker();
  const factory = new CorpusIndexFactory(walker);
  const noStack = new Error('no stack');
  delete noStack.stack;
  const sync = vi.spyOn(walker, 'walk');
  const asyncWalk = vi.spyOn(walker, 'walkAsync');
  try {
    for (const fault of ['reader unavailable', noStack]) {
      sync.mockImplementationOnce(() => { throw fault; });
      asyncWalk.mockRejectedValueOnce(fault);
      assert.equal(factory.buildFresh(tmpdir()), null);
      assert.equal(await factory.buildFreshAsync(tmpdir()), null);
    }
  } finally {
    sync.mockRestore();
    asyncWalk.mockRestore();
  }
});

test('CorpusIndexFactory.buildFresh / buildFreshAsync：不可索引根目录返回 null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-b-'));
  const fileAsRoot = join(root, 'not-a-dir.txt');
  try {
    writeFileSync(fileAsRoot, 'x', 'utf8');
    const factory = new CorpusIndexFactory();
    assert.equal(factory.buildFresh(fileAsRoot), null);
    assert.equal(await factory.buildFreshAsync(fileAsRoot), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
