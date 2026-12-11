/**
 * 覆盖补测：`adapters/spill/fileSpill.ts`（文件外溢 + mtime 回收）。
 *
 * 用真实临时目录（前缀 `attestkern-cov-k-`），不 mock fs：落盘/读回/非法 id 防穿越/按条数与
 * 总字节淘汰最旧/至少保留最新一份/根不存在时 collect 不抛错。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { FileSpill } from '../../../../src/kernel/adapters/spill/fileSpill.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-k-spill-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

test('spill/read：落盘、字节数、按 id 读回；目录懒创建', async () => {
  const root = join(await tempRoot(), 'nested', 'dir');
  const spill = new FileSpill(root);
  const handle = await spill.spill('hello 外溢', 'sess-1');
  assert.match(handle.id, /^spill_[a-z0-9]+_[a-z0-9]+$/u);
  assert.equal(handle.bytes, Buffer.byteLength('hello 外溢', 'utf8'));
  assert.equal(await spill.read(handle.id), 'hello 外溢');
  assert.equal(await spill.read('spill_missing_0'), undefined);
});

test('read：非法 id（目录穿越 / 分隔符 / 空串）一律 undefined', async () => {
  const root = await tempRoot();
  const spill = new FileSpill(root);
  for (const bad of ['../x', 'a/b', 'a\\b', '', '.', 'spill id']) {
    assert.equal(await spill.read(bad), undefined, bad);
  }
});

test('collect：根不存在 ⇒ readdir 失败只告警并返回 0（不抛错）', async () => {
  const spill = new FileSpill(join(await tempRoot(), 'never-created'));
  assert.equal(await spill.collect(), 0);
});

test('collect：条数上限按 mtime 淘汰最旧，至少保留最新一份', async () => {
  const root = await tempRoot();
  const files = ['old.txt', 'mid.txt', 'new.txt'];
  for (const [index, name] of files.entries()) {
    const file = join(root, name);
    await writeFile(file, 'x'.repeat(8), 'utf8');
    const stamp = new Date(1_700_000_000_000 + index * 1_000);
    await utimes(file, stamp, stamp);
  }
  const spill = new FileSpill(root, { maxFiles: 2 });
  assert.equal(await spill.collect(), 1);
  const left = (await readdir(root)).sort();
  assert.deepEqual(left, ['mid.txt', 'new.txt']);
  assert.equal(existsSync(join(root, 'old.txt')), false);

  // 再收一次：已满足上限 ⇒ 不再删。
  assert.equal(await spill.collect(), 0);
});

test('collect：总字节上限按 mtime 淘汰，直到回到预算内或只剩一份', async () => {
  const root = await tempRoot();
  for (const [index, name] of ['a.txt', 'b.txt', 'c.txt'].entries()) {
    const file = join(root, name);
    await writeFile(file, 'abcd', 'utf8');
    const stamp = new Date(1_700_000_000_000 + index * 1_000);
    await utimes(file, stamp, stamp);
  }
  const spill = new FileSpill(root, { maxBytes: 5, maxFiles: 0 });
  assert.equal(await spill.collect(), 2);
  assert.deepEqual(await readdir(root), ['c.txt']);
});

test('collect：单份就超字节预算也不删（否则读不回本次输出）', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'huge.txt'), 'x'.repeat(100), 'utf8');
  const spill = new FileSpill(root, { maxBytes: 5 });
  assert.equal(await spill.collect(), 0);
  assert.equal(existsSync(join(root, 'huge.txt')), true);
});

test('collect：两个上限都为 0 ⇒ 直接跳过回收；非 .txt 文件不参与计量', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'keep.log'), 'x'.repeat(100), 'utf8');
  await writeFile(join(root, 'old.txt'), 'x'.repeat(100), 'utf8');
  const noLimits = new FileSpill(root, { maxFiles: 0, maxBytes: 0 });
  assert.equal(await noLimits.collect(), 0);
  assert.equal(existsSync(join(root, 'old.txt')), true);

  // 只数 .txt：当前 1 个 txt ⇒ maxFiles=1 时不删。
  const onlyTxt = new FileSpill(root, { maxFiles: 1, maxBytes: 0 });
  assert.equal(await onlyTxt.collect(), 0);
});

test('spill 后自动回收（写入即触发 collect，且淘汰的是更旧的一份）', async () => {
  const root = await tempRoot();
  const spill = new FileSpill(root, { maxFiles: 1 });
  const first = await spill.spill('first', 's');
  // 把第一份的 mtime 钉死在过去，让淘汰顺序与文件名/目录枚举顺序无关。
  const ancient = new Date('2000-01-01T00:00:00.000Z');
  await utimes(join(root, `${first.id}.txt`), ancient, ancient);
  const second = await spill.spill('second', 's');
  const names = await readdir(root);
  assert.deepEqual(names, [`${second.id}.txt`]);
  assert.equal(await spill.read(first.id), undefined, '旧文件被回收');
  assert.equal(await spill.read(second.id), 'second');
});
