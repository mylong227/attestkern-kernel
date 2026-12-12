/**
 * 记忆信任档的单一真源（2026-12-12 CR5 P2 / R5-p23-7）。
 *
 * 判据：`provenance.sourceTrust` 是来源档唯一真源；执行档 `fact.trust` 必须与它同源——
 * `remember` 工具写入的 tool 来源事实不得被标可信（回灌过滤/标签/召回罚分都读 `trust`）。
 * 旧存档里「provenance=tool 但 trust 缺省/trusted」的行在载入时同样归一。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test } from 'vitest';

import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';

const roots: string[] = [];
const makePath = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-memory-trust-'));
  roots.push(root);
  return join(root, '.attestkern', 'longterm', 'memory.jsonl');
};

const facts = (path: string): FileLongTermMemory => new FileLongTermMemory(path);

const factOf = (id: string, text: string, extra: Partial<MemoryFact> = {}): MemoryFact => ({
  id,
  text,
  importance: 3,
  createdAt: '2026-12-12T00:00:00.000Z',
  sessionId: 'session',
  source: 'tool',
  ...extra,
});

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('remember 工具写入（source:tool，trust 缺省）⇒ 执行档为 untrusted，与 provenance 同源', () => {
  const memory = facts(makePath());
  memory.remember(factOf('tool-fact', '约定：先读配置'));
  const stored = memory.get('tool-fact');
  assert.equal(stored?.provenance?.sourceTrust, 'tool');
  assert.equal(stored?.trust, 'untrusted', 'tool 来源事实不得被当可信');
});

test('旧式矛盾（provenance=tool + trust=trusted）⇒ 以 provenance 为准降为 untrusted', () => {
  const memory = facts(makePath());
  memory.remember(
    factOf('contradict', '偏好：用 pnpm', {
      trust: 'trusted',
      provenance: { sourceEventIds: [], contentHash: 'a'.repeat(64), sourceTrust: 'tool' },
    }),
  );
  const stored = memory.get('contradict');
  assert.equal(stored?.provenance?.sourceTrust, 'tool');
  assert.equal(stored?.trust, 'untrusted');
});

test('蒸馏事实（consolidated 来源）保持可信档；显式 untrusted 仍更严', () => {
  const memory = facts(makePath());
  memory.remember(factOf('distilled', '项目使用 pnpm', { source: 'consolidated' }));
  assert.equal(memory.get('distilled')?.provenance?.sourceTrust, 'consolidated');
  assert.equal(memory.get('distilled')?.trust, undefined, '蒸馏事实不该被误标 untrusted');

  memory.remember(factOf('tainted', '来自工具输出的话', { source: 'consolidated', trust: 'untrusted' }));
  assert.equal(memory.get('tainted')?.trust, 'untrusted', '显式 untrusted 不被放宽');
});

test('载入旧存档：provenance=tool 且 trust 缺省的行 ⇒ 归一为 untrusted（不只新写入）', () => {
  const path = makePath();
  mkdirSync(dirname(path), { recursive: true });
  const legacy = {
    ...factOf('legacy', 'legacy tool fact', { source: 'tool' }),
    provenance: { sourceEventIds: [], contentHash: 'b'.repeat(64), sourceTrust: 'tool' },
  };
  writeFileSync(path, `${JSON.stringify(legacy)}\n`, 'utf8');

  const reloaded = facts(path);
  assert.equal(reloaded.get('legacy')?.provenance?.sourceTrust, 'tool');
  assert.equal(reloaded.get('legacy')?.trust, 'untrusted');
});
