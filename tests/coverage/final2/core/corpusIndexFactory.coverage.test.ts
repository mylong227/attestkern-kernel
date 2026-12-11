/**
 * 覆盖率补测（final2 / context）：`CorpusIndexFactory` 的 TTL/env 解析与 fail-closed 读取。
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
import { test } from 'vitest';

import { CorpusIndexFactory, DEFAULT_TTL_MS } from '../../../../src/kernel/context/corpusIndexFactory.ts';
import { ENV } from '../../../../src/kernel/config/kernelEnv.ts';

const withEnv = (value: string | undefined, run: () => void): void => {
  const previous = process.env[ENV.repoMapTtlMs];
  if (value === undefined) delete process.env[ENV.repoMapTtlMs];
  else process.env[ENV.repoMapTtlMs] = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env[ENV.repoMapTtlMs];
    else process.env[ENV.repoMapTtlMs] = previous;
  }
};

test('CorpusIndexFactory.ttlMs：override > env > 默认', () => {
  assert.equal(CorpusIndexFactory.ttlMs(1234), 1234);
  withEnv('5000', () => {
    assert.equal(CorpusIndexFactory.ttlMs(undefined), 5000);
  });
  withEnv('not-a-number', () => {
    assert.equal(CorpusIndexFactory.ttlMs(undefined), DEFAULT_TTL_MS);
  });
  withEnv(undefined, () => {
    assert.equal(CorpusIndexFactory.ttlMs(undefined), DEFAULT_TTL_MS);
  });
});

test('CorpusIndexFactory.contentHashes：可读目录逐文件哈希，不可读根目录返回 null', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-'));
  const fileAsRoot = join(root, 'not-a-dir.txt');
  try {
    writeFileSync(join(root, 'a.ts'), 'export const A = 1;', 'utf8');
    writeFileSync(fileAsRoot, 'x', 'utf8');
    const hashes = CorpusIndexFactory.contentHashes(root);
    assert.equal(hashes?.size, 1);
    assert.equal(CorpusIndexFactory.contentHashes(fileAsRoot), null);
    assert.equal(CorpusIndexFactory.contentHashes(join(root, 'missing')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexFactory.buildFresh / buildFreshAsync：成功路径返回语料与产物表', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-ok-'));
  try {
    writeFileSync(join(root, 'a.ts'), 'export function alpha(): number {\n  return 1;\n}\n', 'utf8');
    const fresh = CorpusIndexFactory.buildFresh(root);
    assert.ok(fresh !== null);
    assert.ok(fresh.corpus.files.length > 0);
    const async = await CorpusIndexFactory.buildFreshAsync(root);
    assert.ok(async !== null);
    assert.ok(async.corpus.files.length > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexFactory.buildFresh / buildFreshAsync：不可索引根目录返回 null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-factory-b-'));
  const fileAsRoot = join(root, 'not-a-dir.txt');
  try {
    writeFileSync(fileAsRoot, 'x', 'utf8');
    assert.equal(CorpusIndexFactory.buildFresh(fileAsRoot), null);
    assert.equal(await CorpusIndexFactory.buildFreshAsync(fileAsRoot), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
