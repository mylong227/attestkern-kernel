/**
 * final 收口 · `src/kernel/adapters/spill/**`：文件外溢的回收策略（条数/字节/至少留一份/删不掉）
 * 与内存外溢的字节预算 LRU。
 *
 * 全部在 `attestkern-final-b-spill-` 临时目录内操作，不触网络/子进程。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { DEFAULT_SPILL_MAX_BYTES, DEFAULT_SPILL_MAX_FILES, FileSpill } from '../../../../src/kernel/adapters/spill/fileSpill.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-final-b-spill-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FileSpill：写入/读回、非法 id 与缺失 id 都不抛错', async () => {
  const dir = makeTempDir();
  const spill = new FileSpill(join(dir, 'spill'));
  assert.equal(spill.name, 'file');
  const handle = await spill.spill('完整内容', 'sess-1');
  assert.equal(handle.bytes, Buffer.byteLength('完整内容', 'utf8'));
  assert.equal(await spill.read(handle.id), '完整内容');
  assert.equal(await spill.read('../etc/passwd'), undefined, '目录穿越 id 一律拒绝');
  assert.equal(await spill.read('missing-id'), undefined);
});

test('FileSpill：默认上限常量与「目录不存在时 collect 只告警」', async () => {
  assert.equal(DEFAULT_SPILL_MAX_FILES, 512);
  assert.equal(DEFAULT_SPILL_MAX_BYTES, 64 * 1024 * 1024);
  const dir = makeTempDir();
  const spill = new FileSpill(join(dir, 'never-created'));
  assert.equal(await spill.collect(), 0, 'readdir 失败返回 0 而不是抛错');
});

test('FileSpill：两个上限都关闭时 collect 直接返回 0', async () => {
  const dir = makeTempDir();
  const spill = new FileSpill(dir, { maxFiles: 0, maxBytes: 0 });
  await spill.spill('a', 's');
  assert.equal(await spill.collect(), 0);
});

test('FileSpill：按条数回收最旧，且至少保留最新一份', async () => {
  const dir = makeTempDir();
  const spill = new FileSpill(dir, { maxFiles: 2 });
  const handles: { readonly id: string; readonly bytes: number }[] = [];
  for (let i = 0; i < 4; i += 1) {
    handles.push(await spill.spill(`content-${String(i)}`, 's'));
  }
  assert.equal(readdirSync(dir).length, 2, '每次 spill 后自动回收到上限');
  const newest = handles.at(-1);
  assert.equal(newest === undefined ? undefined : await spill.read(newest.id), 'content-3');
});

test('FileSpill：单份超字节预算也不删（至少留一份）', async () => {
  const dir = makeTempDir();
  const spill = new FileSpill(dir, { maxFiles: 0, maxBytes: 1 });
  const handle = await spill.spill('way too big', 's');
  assert.equal(await spill.collect(), 0);
  assert.equal(await spill.read(handle.id), 'way too big');
});

test('FileSpill：按字节预算回收较旧文件', async () => {
  const dir = makeTempDir();
  const spill = new FileSpill(dir, { maxFiles: 0, maxBytes: 4 });
  await spill.spill('1234', 's');
  await spill.spill('5678', 's');
  await spill.spill('abcd', 's');
  const names = readdirSync(dir);
  assert.equal(names.length, 1, '总字节超预算后只留最新一份');
});

test('FileSpill：删不掉的条目计入名额但不中断回收', async () => {
  const dir = makeTempDir();
  // 目录同名 old.txt：rm(force) 对目录抛错 ⇒ catch 分支。
  mkdirSync(join(dir, 'old.txt'));
  const spill = new FileSpill(dir, { maxFiles: 1 });
  await spill.spill('fresh', 's');
  const removed = await spill.collect();
  assert.equal(removed, 0, '唯一可删的新文件被「至少留一份」保护');
  assert.equal(readdirSync(dir).length, 2);
});

test('MemorySpill：读写与 LRU 续命、stats 记账', async () => {
  const spill = new MemorySpill();
  assert.equal(spill.name, 'memory');
  const first = await spill.spill('aaaa', 's');
  const second = await spill.spill('bbbb', 's');
  assert.deepEqual(spill.stats(), { entries: 2, bytes: 8 });
  assert.equal(await spill.read(first.id), 'aaaa');
  assert.equal(await spill.read('missing'), undefined);
  assert.equal(await spill.read(second.id), 'bbbb');
  assert.deepEqual(spill.stats(), { entries: 2, bytes: 8 });
});

test('MemorySpill：超字节预算淘汰最旧，至少保留最新一份', async () => {
  const spill = new MemorySpill({ maxBytes: 10 });
  const first = await spill.spill('aaaa', 's');
  const second = await spill.spill('bbbb', 's');
  const third = await spill.spill('cccc', 's');
  assert.equal(await spill.read(first.id), undefined, '最旧的被淘汰');
  assert.equal(await spill.read(second.id), 'bbbb');
  assert.equal(await spill.read(third.id), 'cccc');
  assert.deepEqual(spill.stats(), { entries: 2, bytes: 8 });

  const single = new MemorySpill({ maxBytes: 1 });
  const huge = await single.spill('big', 's');
  assert.equal(await single.read(huge.id), 'big', '单份超预算也保留');
});

test('MemorySpill：非法上限回落默认、0 表示不限制', async () => {
  const fallback = new MemorySpill({ maxBytes: Number.NaN });
  const a = await fallback.spill('x'.repeat(10), 's');
  assert.equal(await fallback.read(a.id), 'x'.repeat(10));

  const unlimited = new MemorySpill({ maxBytes: 0 });
  const b = await unlimited.spill('y'.repeat(10), 's');
  const c = await unlimited.spill('z'.repeat(10), 's');
  assert.deepEqual(unlimited.stats(), { entries: 2, bytes: 20 });
  assert.equal(await unlimited.read(b.id), 'y'.repeat(10));
  assert.equal(await unlimited.read(c.id), 'z'.repeat(10));

  const floored = new MemorySpill({ maxBytes: 2.9 });
  const d = await floored.spill('aa', 's');
  assert.equal(await floored.read(d.id), 'aa');
});
