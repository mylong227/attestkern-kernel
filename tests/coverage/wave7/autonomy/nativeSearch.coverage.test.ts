/**
 * wave7 补测 · 原生启动器定位 + BM25 索引。
 *
 * - `AttestCliLocator`：环境变量显式覆盖、仓内产物候选、PATH 扫描、找不到时 fail-closed；
 *   为覆盖「仓内没有构建产物 / 仓根判据找不到 package.json」这两条分支，本文件把
 *   `node:fs.existsSync` 换成可编程桩（不删任何真实文件、不启动进程）。
 * - `Bm25Index`：空文档、连续清空与回填、增量替换和全量重建的一致性、未收录词与 limit 边界。
 *
 * 无真实子进程 / 网络 / 图像库。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, vi } from 'vitest';

const fsState = vi.hoisted(() => ({ exists: (path: string): boolean => path.length >= 0 }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  fsState.exists = actual.existsSync;
  return { ...actual, existsSync: (path: string): boolean => fsState.exists(path) };
});

import { attestCliLocator } from '../../../../src/kernel/security/attestCliLocator.ts';
import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

/** 二分状态：只有白名单内的路径存在。 */
const onlyTheseExist = (allowed: readonly string[]): void => {
  fsState.exists = (path) => allowed.includes(path);
};

test('AttestCliLocator：PATH 首段为空时跳过；命中 PATH 目录即返回', () => {
  // 用**真实临时目录**而非 'C:' 假目录：POSIX 上 `C:` 只是普通目录名，`;;C:/…` 的
  // 空段跳过语义与 win32 相同，但假盘符路径让「PATH 命中」的判定依赖 mock 与
  // join/normalize 的形态巧合（Linux CI 实测 undefined）。真实目录两平台等价。
  const binDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-bin-'));
  const binName = process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
  const fakeBin = join(binDir, binName);
  writeFileSync(fakeBin, '', 'utf8');
  onlyTheseExist([fakeBin]);
  try {
    const found = KernelEnv.withSnapshot(
      { ATTESTKERN_CLI_BIN: '', PATH: `${delimiter}${delimiter}${binDir}` },
      () => attestCliLocator.tryLocate(),
    );
    assert.equal(found, fakeBin);
  } finally {
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('AttestCliLocator：PATH 无候选且仓内无产物时 tryLocate=undefined、locate 抛可执行提示', () => {
  onlyTheseExist([]);
  const environment = { ATTESTKERN_CLI_BIN: '', PATH: '' };
  assert.equal(KernelEnv.withSnapshot(environment, () => attestCliLocator.tryLocate()), undefined);
  assert.throws(
    () => KernelEnv.withSnapshot(environment, () => attestCliLocator.locate()),
    /npm run native:build/u,
  );
});

test('AttestCliLocator：PATH 目录存在但没有同名可执行文件时继续扫描', () => {
  const other = join('C:', 'attestkern-cov-y-empty');
  onlyTheseExist([join(other, 'not-attestkern')]);
  const found = KernelEnv.withSnapshot(
    { ATTESTKERN_CLI_BIN: '', PATH: `${other}${delimiter}${other}` },
    () => attestCliLocator.tryLocate(),
  );
  assert.equal(found, undefined);
});

test('Bm25Index：空文档保留槽位，追加非空文档后只命中新文档', () => {
  const index = new Bm25Index();
  index.addDocument([]);
  assert.equal(index.tokenCount, 0);
  assert.deepEqual(index.search(['alpha'], 5), []);
  index.addDocument(Bm25Index.tokenize('alpha beta'));
  const hits = index.search(Bm25Index.tokenize('alpha'), 5);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.id, 1);
  assert.ok((hits[0]?.score ?? 0) > 0);
  assert.equal(index.tokenCount, 2);
});

test('Bm25Index：连续清空同一槽位，只移除这篇文档的词项和词频', () => {
  const index = new Bm25Index();
  index.addDocuments([['shared', 'left'], ['alpha', 'alpha', 'beta', 'shared'], ['shared', 'right']]);
  assert.equal(index.documentFrequencyOf('alpha'), 1);
  assert.equal(index.documentFrequencyOf('shared'), 3);
  assert.equal(index.tokenCount, 8);

  for (let pass = 0; pass < 2; pass += 1) {
    index.setDocument(1, []);
    assert.equal(index.slotCount, 3);
    assert.equal(index.documentCount, 3);
    assert.equal(index.tokenCount, 4);
    assert.equal(index.documentFrequencyOf('alpha'), 0);
    assert.equal(index.documentFrequencyOf('beta'), 0);
    assert.equal(index.idf('alpha'), 0);
    assert.deepEqual(index.search(['alpha', 'beta'], 3), []);
    assert.equal(index.documentFrequencyOf('shared'), 2);
    assert.deepEqual(index.search(['shared'], 3).map(hit => hit.id), [0, 2]);
  }
});

test('Bm25Index：清空、回填和替换中间槽位后，排名与得分逐次等于全量重建', () => {
  const index = new Bm25Index();
  const left = ['shared', 'alpha'];
  const right = ['shared', 'beta'];
  const original = ['shared', 'alpha', 'middle'];
  index.addDocuments([left, original, right]);
  const query = ['shared', 'alpha', 'beta', 'middle'];
  for (const terms of [[], ['beta', 'beta', 'shared', 'middle'], ['beta', 'shared'], original]) {
    index.setDocument(1, terms);
    const rebuilt = new Bm25Index();
    rebuilt.addDocuments([left, terms, right]);
    assert.equal(index.tokenCount, rebuilt.tokenCount);
    for (const term of query) {
      assert.equal(index.documentFrequencyOf(term), rebuilt.documentFrequencyOf(term));
      assert.deepEqual(index.search([term], 3), rebuilt.search([term], 3));
    }
    assert.deepEqual(index.search(query, 3), rebuilt.search(query, 3));
  }
});

test('Bm25Index：未收录词、limit<=0、空索引与越界替换的边界', () => {
  const empty = new Bm25Index();
  assert.equal(empty.idf('nothing'), 0);
  assert.deepEqual(empty.search(['nothing'], 5), []);

  const index = new Bm25Index();
  index.addDocuments([Bm25Index.tokenize('alpha gamma'), Bm25Index.tokenize('alpha delta')]);
  assert.deepEqual(index.search(['未收录词'], 5), []);
  assert.deepEqual(index.search(Bm25Index.tokenize('alpha'), 0), []);
  assert.deepEqual(index.search(Bm25Index.tokenize('alpha'), -1), []);
  assert.throws(() => index.setDocument(9, []), /槽位越界/u);
  assert.throws(() => index.setDocument(-1, []), /槽位越界/u);
  assert.throws(() => index.setDocument(1.5, []), /槽位越界/u);
  assert.equal(index.slotCount, 2);
});

test('AttestCliLocator：源码仓内产物默认不信任；ATTESTKERN_ALLOW_LOCAL_NATIVE=1 才使用', async () => {
  const { fileURLToPath } = await import('node:url');
  const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
  const name = process.platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
  const local = join(repoRoot, 'native', `${process.platform}-${process.arch}`, name);
  onlyTheseExist([local, join(repoRoot, 'package.json')]);
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_CLI_BIN: '', PATH: '', ATTESTKERN_ALLOW_LOCAL_NATIVE: '1' }, () =>
      attestCliLocator.tryLocate(),
    ),
    local,
  );
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_CLI_BIN: '', PATH: '' }, () => attestCliLocator.tryLocate()),
    undefined,
  );
});