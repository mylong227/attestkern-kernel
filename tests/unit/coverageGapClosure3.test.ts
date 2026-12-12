/**
 * 覆盖率缺口收口（2026-12-12 CR5，第三批）：A2A 租户令牌解析 + `/memories` 台账自愈/修复。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';

import { A2aProtocol } from '../../src/protocols/a2a/a2aProtocol.ts';
import { MemoryDirectoryTool } from '../../src/kernel/adapters/tool/memory/memoryDirectoryTool.ts';

test('A2aProtocol.tenantOfToken：空令牌/无配置/命中/不命中', () => {
  assert.equal(A2aProtocol.tenantOfToken(undefined, {}), undefined);
  assert.equal(A2aProtocol.tenantOfToken('', { a: 'ta' }), undefined);
  assert.equal(A2aProtocol.tenantOfToken('ta', {}), undefined);
  assert.equal(A2aProtocol.tenantOfToken('ta', { a: 'ta', b: 'tb' }), 'a');
  assert.equal(A2aProtocol.tenantOfToken('nope', { a: 'ta' }), undefined);
  assert.equal(A2aProtocol.tenantOfToken('ta-longer', { a: 'ta' }), undefined);
});

test('MemoryDirectoryTool：台账损坏不阻断构造，repair() 重建并原子落盘', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-memory-ledger-'));
  const memories = join(root, '.attestkern', 'longterm', 'memories');
  const ledger = join(dirname(memories), 'directory-ledger.json');
  try {
    mkdirSync(memories, { recursive: true });
    writeFileSync(join(memories, 'note.md'), 'hello', 'utf8');
    writeFileSync(ledger, 'not json', 'utf8');

    // 损坏台账：构造不得抛错（降级/自愈）。
    const tool = new MemoryDirectoryTool(root);
    assert.equal(tool.repair(), true, 'repair 从记忆文件重建台账');
    const rebuilt: unknown = JSON.parse(readFileSync(ledger, 'utf8'));
    assert.equal(typeof rebuilt, 'object');
    assert.notEqual(rebuilt, null);

    // 形状非法（数组而非对象/条目形状）同样走自愈。
    writeFileSync(ledger, JSON.stringify([{ path: 1 }]), 'utf8');
    const tool2 = new MemoryDirectoryTool(root);
    assert.equal(tool2.repair(), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
