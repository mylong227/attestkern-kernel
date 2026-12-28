/**
 * /memories 硬化（2026-12-12 CR5 P1：R5-p20-3 台账原子/降级/自愈、R5-p20-4 realpath 遏制）。
 *
 * 判据：
 *  - 构造期台账损坏/不可写**不得**让内核启动失败，且降级为结构化告警 + 可修复状态；
 *  - 台账落盘是原子的（唯一临时文件 + rename，无 `.tmp` 残留），`repair()` 可从记忆文件重建；
 *  - 词法在内、真实指向区外的 junction/symlink 重定向被拒绝（不写区外）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test, vi } from 'vitest';

import { MemoryDirectoryTool } from '../../src/kernel/adapters/tool/memory/memoryDirectoryTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const roots: string[] = [];
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-mem-hard-'));
  roots.push(root);
  return root;
};

const call = (args: Record<string, unknown>): ToolCall =>
  ({ id: 'c1', name: 'memory', arguments: args }) as unknown as ToolCall;

const ledgerOf = (root: string): string => join(root, '.attestkern', 'longterm', 'directory-ledger.json');

test('目录改名只迁移本目录的记忆，同前缀的相邻目录保持不变', async () => {
  const root = makeRoot();
  const tool = new MemoryDirectoryTool(root);
  for (const folder of ['old', 'older']) {
    const path = `/memories/${folder}/a.md`;
    assert.ok((await tool.handle(call({ command: 'create', path, file_text: folder }))).ok);
  }
  const renamed = await tool.handle(call({ command: 'rename', old_path: '/memories/old', new_path: '/memories/new' }));
  assert.equal(renamed.ok, true);
  for (const [folder, text] of [['new', 'old'], ['older', 'older']] as const) {
    const content = await tool.handle(call({ command: 'view', path: `/memories/${folder}/a.md` }));
    assert.equal(content.output, text);
  }
});

test('等待写锁期间另一写者已创建文件时，保留其内容并释放锁', async () => {
  const tool = new MemoryDirectoryTool(makeRoot());
  const path = '/memories/race.md';
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  let file = '';
  const lock = vi.mocked(openSync).mockImplementation((target, flags, mode) => {
    if (String(target).endsWith('race.md.lock') && flags === 'wx') {
      file = String(target).slice(0, -'.lock'.length);
      writeFileSync(file, 'first', 'utf8');
    }
    return fs.openSync(target, flags, mode);
  });
  try {
    const result = await tool.handle(call({ command: 'create', path, file_text: 'second' }));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /已存在/u);
    assert.equal((await tool.handle(call({ command: 'view', path }))).output, 'first');
    assert.equal(readFileSync(file, 'utf8'), 'first');
    assert.equal(existsSync(`${file}.lock`), false);
  } finally {
    lock.mockReset();
  }
});

test('目录记忆拒绝非法行区间、根目录覆盖和持锁写入，原内容不变', async () => {
  const root = makeRoot();
  const tool = new MemoryDirectoryTool(root);
  const path = '/memories/a.md';
  const create = { command: 'create', path, file_text: 'one\ntwo\nthree' };
  assert.equal((await tool.handle(call(create))).ok, true);
  assert.equal((await tool.handle(call({ ...create, file_text: 'other' }))).ok, false);
  const view = (range: unknown) => tool.handle(call({ command: 'view', path, view_range: range }));
  for (const range of ['bad', [1], [0, 2], [2, 1]]) assert.equal((await view(range)).ok, false);
  assert.equal((await view([2, -1])).output, 'two\nthree');
  assert.equal((await view([1, 2])).output, 'one\ntwo');
  const rename = await tool.handle(call({ command: 'rename', old_path: path, new_path: '/memories' }));
  assert.equal(rename.ok, false);
  const dir = join(root, '.attestkern', 'longterm', 'memories');
  writeFileSync(join(dir, 'a.md.lock'), 'locked');
  const insert = { command: 'insert', path, insert_line: 0, insert_text: 'blocked' };
  assert.equal((await tool.handle(call(insert))).ok, false);
  writeFileSync(join(dir, 'b.md.lock'), 'locked');
  assert.equal((await tool.handle(call({ ...create, path: '/memories/b.md', file_text: 'new' }))).ok, false);
  writeFileSync(join(dir, '.ledger.lock'), 'locked');
  assert.match((await tool.handle(call({ command: 'delete', path }))).error ?? '', /锁定/);
  assert.equal((await view([1, -1])).output, create.file_text);
});

/** 建一条目录 junction/symlink（Windows 用 junction，无需管理员）。 */
const linkDir = (target: string, link: string): void => {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
};

const removeLink = (link: string): void => {
  // junction 在 Windows 上是「目录型重解析点」：recursive 只用于删除链接本身，
  // 不会跟进目标目录（已实测）；POSIX 的 dir symlink 同样按链接删除。
  rmSync(link, { recursive: true, force: true });
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('构造期台账损坏：不抛错、结构化降级、可从记忆文件自愈（repair + 写命令恢复）', async () => {
  const root = makeRoot();
  const ledger = ledgerOf(root);
  mkdirSync(join(root, '.attestkern', 'longterm', 'memories'), { recursive: true });
  writeFileSync(join(root, '.attestkern', 'longterm', 'memories', 'kept.md'), 'project uses pnpm', 'utf8');
  writeFileSync(ledger, '{"broken":', 'utf8');

  // 关键判据：损坏台账不得让构造（内核启动路径）失败。
  expect(() => new MemoryDirectoryTool(root)).not.toThrow();

  const tool = new MemoryDirectoryTool(root);
  assert.equal(tool.repair(), true, '记忆文件可重建 → repair() 成功');
  const rebuilt = JSON.parse(readFileSync(ledger, 'utf8')) as { id: string; provenance: { contentHash: string }; source: string }[];
  assert.equal(rebuilt.length, 1, '按记忆文件重建出既有事实');
  assert.equal(rebuilt[0]?.id, join(root, '.attestkern', 'longterm', 'memories', 'kept.md'));
  assert.match(rebuilt[0]?.provenance.contentHash ?? '', /^[0-9a-f]{64}$/u);

  const created = await tool.handle(call({ command: 'create', path: '/memories/after-repair.md', file_text: 'recovered' }));
  assert.equal(created.ok, true, '自愈后台账可用，写命令照常');
});

test('台账落盘原子：无 .tmp 残留；重复写入后 JSON 仍完整可解析', async () => {
  const root = makeRoot();
  const tool = new MemoryDirectoryTool(root);
  assert.equal((await tool.handle(call({ command: 'create', path: '/memories/a.md', file_text: 'a' }))).ok, true);
  assert.equal((await tool.handle(call({ command: 'create', path: '/memories/b.md', file_text: 'b' }))).ok, true);

  const longterm = join(root, '.attestkern', 'longterm');
  const leftovers = readdirSync(longterm).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], '不得留下临时文件');
  const ledger = JSON.parse(readFileSync(ledgerOf(root), 'utf8')) as { id: string }[];
  assert.equal(ledger.length, 2);
});

test('台账无法落盘（目标是目录）：构造不抛、写命令 fail-closed 且文案可行动', async () => {
  const root = makeRoot();
  mkdirSync(ledgerOf(root), { recursive: true });

  expect(() => new MemoryDirectoryTool(root)).not.toThrow();
  const tool = new MemoryDirectoryTool(root);
  const result = await tool.handle(call({ command: 'create', path: '/memories/x.md', file_text: 'x' }));
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /memory-ledger-unavailable/u);
  assert.match(result.error ?? '', /directory-ledger\.json/u);
  assert.equal(tool.repair(), false, '落盘仍失败 ⇒ repair 如实返回 false');
});

test('/memories 内 junction 指向区外：词法在内也被拒绝（不写区外）', async () => {
  const root = makeRoot();
  const outside = makeRoot();
  const tool = new MemoryDirectoryTool(root);
  assert.equal((await tool.handle(call({ command: 'create', path: '/memories/seed.md', file_text: 'seed' }))).ok, true);

  const link = join(root, '.attestkern', 'longterm', 'memories', 'escape');
  linkDir(outside, link);
  try {
    const result = await tool.handle(call({ command: 'create', path: '/memories/escape/steal.md', file_text: 'payload' }));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /越界|逃逸/u);
    assert.equal(existsSync(join(outside, 'steal.md')), false, '区外不得出现被写入的文件');
  } finally {
    removeLink(link);
  }
});

test('记忆根本身被换成指向区外的 junction：读写同样被拒绝', async () => {
  const root = makeRoot();
  const outside = makeRoot();
  mkdirSync(join(root, '.attestkern', 'longterm'), { recursive: true });
  const memories = join(root, '.attestkern', 'longterm', 'memories');
  linkDir(outside, memories);

  const tool = new MemoryDirectoryTool(root);
  try {
    const created = await tool.handle(call({ command: 'create', path: '/memories/outside.md', file_text: 'payload' }));
    assert.equal(created.ok, false);
    assert.match(created.error ?? '', /越界|逃逸/u);
    const viewed = await tool.handle(call({ command: 'view', path: '/memories/outside.md' }));
    assert.equal(viewed.ok, false);
    assert.equal(existsSync(join(outside, 'outside.md')), false);
  } finally {
    removeLink(memories);
  }
});
