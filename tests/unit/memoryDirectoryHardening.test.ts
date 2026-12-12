/**
 * /memories 硬化（2026-12-12 CR5 P1：R5-p20-3 台账原子/降级/自愈、R5-p20-4 realpath 遏制）。
 *
 * 判据：
 *  - 构造期台账损坏/不可写**不得**让内核启动失败，且降级为结构化告警 + 可修复状态；
 *  - 台账落盘是原子的（唯一临时文件 + rename，无 `.tmp` 残留），`repair()` 可从记忆文件重建；
 *  - 词法在内、真实指向区外的 junction/symlink 重定向被拒绝（不写区外）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';

import { MemoryDirectoryTool } from '../../src/kernel/adapters/tool/memory/memoryDirectoryTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const roots: string[] = [];
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-mem-hard-'));
  roots.push(root);
  return root;
};

const call = (args: Record<string, unknown>): ToolCall =>
  ({ id: 'c1', name: 'memory', arguments: args }) as unknown as ToolCall;

const ledgerOf = (root: string): string => join(root, '.attestkern', 'longterm', 'directory-ledger.json');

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
