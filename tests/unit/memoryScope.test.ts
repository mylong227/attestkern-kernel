import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';

const NOW = Date.parse('2026-12-17T00:00:00Z');
const factOf = (id: string, text: string, scopeId?: string): MemoryFact => ({
  id,
  text,
  importance: 3,
  createdAt: '2026-12-17T00:00:00.000Z',
  sessionId: 'scope-session',
  source: 'tool',
  ...(scopeId !== undefined ? { scopeId } : {}),
});

test('长期记忆强制作用域：写入钉域、召回/枚举按域过滤、跨域请求 fail-closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-memory-scope-'));
  const path = join(dir, 'memory.jsonl');
  try {
    const tenantA = new FileLongTermMemory(path, undefined, 90, () => NOW, 0.5, false, {
      persist: true,
      scopeId: 'tenant-a',
      governance: false,
    });
    tenantA.remember(factOf('a-1', 'alpha preference'));
    assert.equal(tenantA.all()[0]?.scopeId, 'tenant-a');
    assert.equal(tenantA.count, 1);
    assert.equal(tenantA.recall('alpha', 5).length, 1);
    assert.equal(tenantA.recall('beta', 5, 'tenant-b').length, 0);
    assert.equal(tenantA.all('tenant-b').length, 0);
    assert.throws(
      () => tenantA.remember(factOf('b-1', 'beta preference', 'tenant-b')),
      /MEMORY_SCOPE_MISMATCH/u,
    );

    const unscoped = new FileLongTermMemory(path, undefined, 90, () => NOW, 0.5, false, {
      persist: true,
      governance: false,
    });
    unscoped.remember(factOf('b-1', 'beta preference', 'tenant-b'));
    assert.equal(unscoped.all().length, 2);
    assert.equal(unscoped.all('tenant-a').length, 1);
    assert.equal(unscoped.all('tenant-b').length, 1);
    assert.equal(unscoped.recall('beta', 5, 'tenant-b').length, 1);
    assert.equal(unscoped.recall('beta', 5, 'tenant-a').length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('长期记忆强制作用域：重启重建的时间图也不泄露其它域事实', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-memory-scope-graph-'));
  const path = join(dir, 'memory.jsonl');
  try {
    const tenantA = new FileLongTermMemory(path, undefined, 90, () => NOW, 0.5, true, {
      persist: true,
      scopeId: 'tenant-a',
      governance: false,
    });
    tenantA.remember(factOf('a-1', 'alice uses pnpm'));
    const unscoped = new FileLongTermMemory(path, undefined, 90, () => NOW, 0.5, true, {
      persist: true,
      governance: false,
    });
    unscoped.remember(factOf('b-1', 'bob uses npm', 'tenant-b'));
    const reloaded = new FileLongTermMemory(path, undefined, 90, () => NOW, 0.5, true, {
      persist: true,
      scopeId: 'tenant-a',
      governance: false,
    });
    assert.ok(reloaded.temporalRecall('alice', NOW).some((hit) => hit.factId === 'a-1'));
    assert.equal(reloaded.temporalRecall('bob', NOW).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
