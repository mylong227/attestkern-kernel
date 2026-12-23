/**
 * 覆盖率补测（域 D / context）：`LongHorizonStateStore` 的**IO 失败面**。
 *
 * 用桩 `node:fs` 强制 stat/read/unlink/rename 失败，验证「读永远不抛、写失败有界降级」：
 *  - `progressBytes` stat 失败 ⇒ 0；
 *  - `writeFeatures` 非法 slug ⇒ AttestError（fail-closed）；
 *  - `backupCorrupt` 的 unlink/rename 失败 ⇒ 不阻断 ensure 修复；
 *  - `trimProgressIfNeeded` 的 stat/read 失败 ⇒ 原样保留（不把「追加成功」改判失败）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

/** 失败注入开关（按路径后缀精确命中，避免误伤其它文件）。 */
const state = vi.hoisted(() => ({
  failStatSuffix: '',
  failReadSuffix: '',
  failUnlink: false,
  failRename: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const hits = (path: unknown, suffix: string): boolean =>
    suffix !== '' && String(path).endsWith(suffix);
  return {
    ...actual,
    statSync: (path: Parameters<typeof actual.statSync>[0], ...rest: []): unknown => {
      if (hits(path, state.failStatSuffix)) throw new Error('stat denied');
      return (actual.statSync as (...args: unknown[]) => unknown)(path, ...rest);
    },
    readFileSync: (path: Parameters<typeof actual.readFileSync>[0], ...rest: []): unknown => {
      if (hits(path, state.failReadSuffix)) throw new Error('read denied');
      return (actual.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    },
    unlinkSync: (path: Parameters<typeof actual.unlinkSync>[0]): void => {
      if (state.failUnlink) throw new Error('unlink denied');
      actual.unlinkSync(path);
    },
    renameSync: (
      from: Parameters<typeof actual.renameSync>[0],
      to: Parameters<typeof actual.renameSync>[1],
    ): void => {
      if (state.failRename) throw new Error('rename denied');
      actual.renameSync(from, to);
    },
  };
});

import { LongHorizonStateStore } from '../../../src/kernel/autonomy/longHorizonStateStore.ts';

/** 建一个有效 store + 任务目录。 */
const withStore = async (
  run: (store: LongHorizonStateStore, directory: string) => Promise<void>,
): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  const directory = join(root, '.attestkern', 'tasks', 'sess-store');
  mkdirSync(directory, { recursive: true });
  const store = new LongHorizonStateStore({
    directory,
    valid: true,
    slug: 'sess-store',
    options: { workspaceRoot: root, slug: 'sess-store' },
  });
  try {
    await run(store, directory);
  } finally {
    state.failStatSuffix = '';
    state.failReadSuffix = '';
    state.failUnlink = false;
    state.failRename = false;
    rmSync(root, { recursive: true, force: true });
  }
};

test('progressBytes：stat 失败收敛为 0（不抛）', async () => {
  await withStore(async (store, directory) => {
    writeFileSync(join(directory, 'progress.md'), 'hello', 'utf8');
    assert.equal(store.progressBytes(), 5);
    state.failStatSuffix = 'progress.md';
    assert.equal(store.progressBytes(), 0);
    state.failStatSuffix = '';
  });
});

test('writeFeatures：非法 slug 的路径越界 fail-closed 抛 AttestError', () => {
  const invalid = new LongHorizonStateStore({
    directory: '',
    valid: false,
    slug: 'bad',
    options: { workspaceRoot: '/virtual', slug: 'bad' },
  });
  assert.throws(() => invalid.writeFeatures({
    schemaVersion: 1,
    slug: 'bad',
    title: '',
    verifyCommand: undefined,
    createdAt: '2026-12-06T00:00:00.000Z',
    features: [],
  }), /路径越界/u);
});

test('backupCorrupt：无效 slug / 文件缺失 / unlink 失败 / rename 失败都不抛', async () => {
  const invalid = new LongHorizonStateStore({
    directory: '',
    valid: false,
    slug: 'bad',
    options: { workspaceRoot: '/virtual', slug: 'bad' },
  });
  assert.doesNotThrow(() => invalid.backupCorrupt());

  await withStore(async (store, directory) => {
    // 文件缺失：直接返回。
    assert.doesNotThrow(() => store.backupCorrupt());

    const featuresPath = join(directory, 'features.json');
    writeFileSync(featuresPath, '{"features": []}', 'utf8');
    // 造 6 份历史备份：cleanup 会尝试删除最旧的 1 份，失败也只吞掉。
    for (let index = 0; index < 6; index += 1) {
      writeFileSync(join(directory, `features.json.corrupt-20200101-00000${String(index)}`), '{}', 'utf8');
    }
    state.failUnlink = true;
    assert.doesNotThrow(() => store.backupCorrupt());
    assert.equal(existsSync(featuresPath), false);
    const afterUnlinkFailure = readdirSync(directory).filter((name) =>
      name.startsWith('features.json.corrupt-'),
    );
    assert.equal(afterUnlinkFailure.length, 7);
    state.failUnlink = false;

    // 重新放一份 features.json，让 rename 失败（外层 catch 吞掉、原文件保留）。
    writeFileSync(featuresPath, '{"features": []}', 'utf8');
    state.failRename = true;
    assert.doesNotThrow(() => store.backupCorrupt());
    assert.equal(existsSync(featuresPath), true);
    state.failRename = false;
  });
});

test('trimProgressIfNeeded：stat/read 失败原样保留，不把追加改判失败', async () => {
  await withStore(async (store, directory) => {
    const progressPath = join(directory, 'progress.md');
    const big = `${'a'.repeat(300 * 1024)}\n## tail\n`;
    writeFileSync(progressPath, big, 'utf8');

    state.failStatSuffix = 'progress.md';
    assert.doesNotThrow(() => store.trimProgressIfNeeded(progressPath));
    assert.equal(readFileSync(progressPath, 'utf8').length, big.length);
    state.failStatSuffix = '';

    state.failReadSuffix = 'progress.md';
    assert.doesNotThrow(() => store.trimProgressIfNeeded(progressPath));
    state.failReadSuffix = '';
    assert.equal(readFileSync(progressPath, 'utf8').length, big.length);

    // 裁剪写回失败（rename 抛不可重试错误）⇒ 吞掉，不改判「追加已成功」。
    state.failRename = true;
    assert.doesNotThrow(() => store.trimProgressIfNeeded(progressPath));
    state.failRename = false;
    assert.equal(readFileSync(progressPath, 'utf8').length, big.length);
  });
});
