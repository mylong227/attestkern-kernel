/**
 * 覆盖补测：`adapters/memory/fileScratchpad.ts`（文件便签）。
 *
 * 真实临时目录（前缀 `attestkern-cov-q-`）；覆盖落盘/读回/条数上限/损坏文件 fail-soft/
 * 写盘失败 fail-soft（用「根路径其实是文件」制造 ENOTDIR，不 mock fs）。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { FileScratchpad } from '../../../../src/kernel/adapters/memory/fileScratchpad.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-scratch-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const seed = async (root: string, content: string): Promise<string> => {
  const file = join(root, '.attestkern', 'scratchpad.json');
  await mkdir(join(root, '.attestkern'), { recursive: true });
  await writeFile(file, content, 'utf8');
  return file;
};

test('append：新条在最前；空白正文拒收；tags 仅非空时落盘', async () => {
  const root = await tempRoot();
  const pad = new FileScratchpad(() => root);
  assert.equal(pad.name, 'file-scratchpad');
  const first = pad.append('第一条');
  assert.ok(first !== undefined);
  assert.match(first.id, /^note-\d+-\d+$/u);
  assert.equal(typeof first.at, 'string');
  assert.equal(first.tags, undefined);

  const second = pad.append('  第二条  ', ['handoff', 'reset-point']);
  assert.ok(second !== undefined);
  assert.deepEqual(second.tags, ['handoff', 'reset-point']);

  const notes = pad.recent();
  assert.deepEqual(
    notes.map((note) => note.text),
    ['  第二条  ', '第一条'],
  );

  assert.equal(pad.append('   '), undefined);
  assert.equal(pad.append(''), undefined);
  const untagged = pad.append('x', []);
  assert.ok(untagged !== undefined);
  assert.equal(untagged.tags, undefined, '空 tags 不写入 tags 字段');

  const raw = JSON.parse(await readFile(pad.filePath(), 'utf8')) as unknown[];
  assert.equal(raw.length, 3);
});

test('recent / latest：k 上限、0 返回空、无文件返回空', async () => {
  const root = await tempRoot();
  const pad = new FileScratchpad(() => root);
  assert.deepEqual(pad.recent(), []);
  assert.equal(pad.latest(), undefined);

  for (const text of ['a', 'b', 'c']) pad.append(text);
  assert.deepEqual(pad.recent(2).map((note) => note.text), ['c', 'b']);
  assert.deepEqual(pad.recent(0), []);
  assert.equal(pad.latest()?.text, 'c');
});

test('maxNotes：只保留最近 N 条（缺省 50；0 收窄为 1；小数向下取整）', async () => {
  const zeroRoot = await tempRoot();
  const one = new FileScratchpad(() => zeroRoot, { maxNotes: 0 });
  for (const text of ['a', 'b']) one.append(text);
  assert.deepEqual(one.recent(10).map((note) => note.text), ['b'], '0 收窄为至少保留 1 条');

  const root = await tempRoot();
  const pad = new FileScratchpad(() => root, { maxNotes: 2 });
  for (const text of ['a', 'b', 'c']) pad.append(text);
  assert.deepEqual(pad.recent(10).map((note) => note.text), ['c', 'b']);

  const root2 = await tempRoot();
  const floored = new FileScratchpad(() => root2, { maxNotes: 1.9 });
  for (const text of ['x', 'y']) floored.append(text);
  assert.deepEqual(floored.recent(10).map((note) => note.text), ['y']);
});

test('readAll：损坏 JSON / 非数组 / 非法条目一律 fail-soft', async () => {
  const root = await tempRoot();
  const pad = new FileScratchpad(() => root);
  const file = await seed(root, '{ not json');
  assert.deepEqual(pad.recent(), []);

  await writeFile(file, JSON.stringify({ notes: [] }), 'utf8');
  assert.deepEqual(pad.recent(), []);

  await writeFile(
    file,
    JSON.stringify([
      { id: '1', at: 't', text: 'good' },
      { id: '2', at: 't', text: 42 },
      null,
      'str',
      { id: '3', at: 't' },
    ]),
    'utf8',
  );
  assert.deepEqual(
    pad.recent().map((note) => note.id),
    ['1'],
  );
});

test('clear：目录不存在时先创建再写空数组（幂等）', async () => {
  const root = await tempRoot();
  const pad = new FileScratchpad(() => root);
  pad.append('a');
  pad.clear();
  assert.deepEqual(pad.recent(), []);
  assert.equal((await readFile(pad.filePath(), 'utf8')).trim(), '[]');
  pad.clear();
  assert.deepEqual(pad.recent(), []);
});

test('filePath：工作区根 getter 运行时切换 ⇒ 落盘到新项目', async () => {
  const first = await tempRoot();
  const second = await tempRoot();
  let current = first;
  const pad = new FileScratchpad(() => current);
  pad.append('one');
  current = second;
  assert.equal(pad.filePath(), join(second, '.attestkern', 'scratchpad.json'));
  assert.equal(pad.latest(), undefined);
  pad.append('two');
  assert.deepEqual(pad.recent().map((note) => note.text), ['two']);
});

test('写盘失败 fail-soft：根路径其实是文件 ⇒ append 返回 undefined、clear 静默', async () => {
  const root = await tempRoot();
  const blocker = join(root, 'blocker');
  await writeFile(blocker, 'file', 'utf8');
  const pad = new FileScratchpad(() => blocker);
  assert.equal(pad.append('x'), undefined);
  assert.doesNotThrow(() => pad.clear());
  assert.deepEqual(pad.recent(), []);
});
