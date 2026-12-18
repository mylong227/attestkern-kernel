/**
 * FileLongTermMemory 容量淘汰与落盘一致性回归（2026-11-08 审计 P0）。
 *
 * 缺陷形态：`remember()` 先 `enforceCapacity()`（超上限时**整文件重写**），随后**无条件 append**
 * 同一条事实。两个后果：
 *  - 新事实未被淘汰 ⇒ 文件里出现两遍（重启后同 id 双份，`get`/`delete` 只命中第一份）；
 *  - 新事实恰是淘汰对象 ⇒ 内存里已删除，文件却被 append 写回 ⇒ 重启后**复活**。
 *
 * 判据：落盘结果必须与内存事实集逐条一致（条数、id 唯一性、淘汰优先级）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';

const dirs: string[] = [];

const tempFile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-longterm-'));
  dirs.push(dir);
  return join(dir, 'longterm', 'memory.jsonl');
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const factOf = (id: string, importance: number): MemoryFact => ({
  id,
  text: `事实 ${id}`,
  importance,
  createdAt: '2026-11-08T00:00:00.000Z',
  sessionId: 'sess-test',
  source: 'tool',
});

const open = (path: string, maxFacts: number): FileLongTermMemory =>
  new FileLongTermMemory(path, undefined, 90, () => Date.parse('2026-11-08T00:00:00.000Z'), 0.5, false, {
    maxFacts,
  });

test('未淘汰时：append 单条，落盘条数与内存一致（无重复）', () => {
  const path = tempFile();
  const memory = open(path, 10);
  memory.remember(factOf('f0', 1));
  memory.remember(factOf('f1', 2));
  const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line !== '');
  assert.equal(lines.length, 2);
  const reloaded = open(path, 10);
  assert.deepEqual(
    reloaded.all().map((fact) => fact.id),
    ['f0', 'f1'],
  );
});

test('发生淘汰时：落盘条数 = 上限，且同 id 不重复', () => {
  const path = tempFile();
  const memory = open(path, 2);
  memory.remember(factOf('f0', 1));
  memory.remember(factOf('f1', 5));
  memory.remember(factOf('f2', 5));
  assert.equal(memory.count, 2);
  const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line !== '');
  assert.equal(lines.length, 2, '淘汰后不得再 append 出第三行');
  const reloaded = open(path, 2);
  const ids = reloaded.all().map((fact) => fact.id);
  assert.equal(new Set(ids).size, ids.length, '同 id 不得双份');
  assert.deepEqual(ids.sort(), ['f1', 'f2']);
});

test('新事实本身被淘汰时：重启后不得复活', () => {
  const path = tempFile();
  const memory = open(path, 1);
  memory.remember(factOf('keep', 5));
  memory.remember(factOf('evict-me', 1));
  assert.deepEqual(
    memory.all().map((fact) => fact.id),
    ['keep'],
  );
  const reloaded = open(path, 1);
  assert.deepEqual(
    reloaded.all().map((fact) => fact.id),
    ['keep'],
    '被淘汰的低重要度事实不得在重启后复活',
  );
});

test('末行损坏时保留原文件，恢复完整记录后无换行也能安全追加', () => {
  const path = tempFile();
  const memory = open(path, 10);
  memory.remember(factOf('f0', 1));
  // 模拟崩溃/断电留下的半截行：去掉最后一个换行并追加垃圾。
  const torn = `${readFileSync(path, 'utf8').replace(/\n$/u, '')}JSON`;
  writeFileSync(path, torn, 'utf8');
  assert.throws(() => memory.remember(factOf('f1', 2)), { code: 'STORAGE_CORRUPT' });
  assert.equal(readFileSync(path, 'utf8'), torn);
  assert.equal(open(path, 10).loadedCompletely, false);
  // 模拟宿主恢复已核对的原始事实，末行仍然没有换行符。
  writeFileSync(path, torn.slice(0, -4), 'utf8');
  memory.remember(factOf('f1', 2));
  const reloaded = open(path, 10);
  const ids = reloaded.all().map((fact) => fact.id);
  assert.deepEqual(ids.sort(), ['f0', 'f1']);
  const lines = readFileSync(path, 'utf8').split('\n');
  assert.equal(
    lines.some((line) => line.includes('{"id":"f1"') && line.includes('JSON')),
    false,
    '新事实不得与半截垃圾行拼成一行',
  );
});
