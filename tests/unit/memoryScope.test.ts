import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';
import { RecallTool } from '../../src/kernel/adapters/tool/memory/recallTool.ts';
import { RememberTool } from '../../src/kernel/adapters/tool/memory/rememberTool.ts';
import { TemporalTripleParser } from '../../src/kernel/adapters/memory/temporalTripleParser.ts';

const NOW = Date.parse('2026-12-17T00:00:00Z');

test('关系句包含多个运算符时以最先出现的关系划分主体', () => {
  const parser = new TemporalTripleParser();
  assert.deepEqual(parser.extract('alice uses tools: git'), { subject: 'alice', predicate: 'use', object: 'tools git' });
  assert.equal(parser.extract('alice: bob uses git')?.predicate, 'is');
});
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
    assert.equal(tenantA.get('a-1', 'tenant-b'), undefined);
    assert.equal(tenantA.get('a-1')?.text, 'alpha preference');
    assert.throws(() => tenantA.recallAt('alpha', 1, { asOfMs: NOW }), /需要时间图/);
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
    assert.deepEqual(reloaded.recallAt('alice', 1, { asOfMs: NOW }, 'tenant-b'), []);
    assert.equal(reloaded.recallAt('alice', 1, { asOfMs: NOW })[0]?.id, 'a-1');
    assert.equal(reloaded.get('b-1'), undefined);
    assert.equal(reloaded.update('b-1', { importance: 4 }), false);
    assert.equal(reloaded.updateMany([
      { id: 'a-1', patch: { importance: 4 } }, { id: 'b-1', patch: { importance: 4 } },
    ]), 1);
    assert.equal(reloaded.delete('b-1'), false);
    assert.equal(reloaded.update('a-1', { importance: 2 }), true);
    assert.equal(reloaded.delete('a-1'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('记忆写入工具拒绝非法生效时间，并把配置作用域传给存储', async () => {
  const saved: MemoryFact[] = [];
  const tool = new RememberTool({
    name: 'record', remember: (fact) => { saved.push(fact); }, recall: () => [], all: () => [], count: 0,
    get: () => undefined, update: () => false, delete: () => false,
  }, 'tenant-a');
  const write = (validAt: unknown) => tool.handle(
    { id: 'save', name: 'remember', arguments: { fact: 'prefer concise output', validAt } },
    { sessionId: 's', workspaceRoot: process.cwd() },
  );
  for (const invalid of [1, 'bad-date']) assert.equal((await write(invalid)).ok, false);
  assert.equal(saved.length, 0);
  assert.equal((await write(new Date(NOW).toISOString())).ok, true);
  assert.equal(saved[0]?.scopeId, 'tenant-a');
});

test('召回工具拒绝损坏或不支持的查询时间，并过滤已删除的事实', async () => {
  const deleted = { ...factOf('x', 'removed'), tombstonedAt: new Date(NOW).toISOString() };
  const memory = {
    name: 'example', remember: () => {}, recall: () => [deleted], all: () => [deleted], count: 1,
    get: () => deleted, update: () => false, delete: () => false,
  };
  const handle = (tool: RecallTool, args: Record<string, unknown>) => tool.handle(
    { id: 'call', name: 'recall', arguments: { query: 'removed', ...args } },
    { sessionId: 's', workspaceRoot: process.cwd() },
  );
  const legacy = new RecallTool(memory);
  const stamp = new Date(NOW).toISOString();
  for (const invalid of [{ asOf: 1 }, { asOf: 'bad' }, { knownAt: 'bad' }, { knownAt: stamp }]) {
    assert.match((await handle(legacy, invalid)).error ?? '', /asOf/);
  }
  assert.match((await handle(legacy, { asOf: stamp })).error ?? '', /不支持/);
  const result = await handle(legacy, {});
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.output ?? '', /removed/);
});

test('旧实例修改、淘汰及删除都保留其它作用域的数据和独立索引', () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-stale-'));
  const open = (scopeId?: string) => new FileLongTermMemory(join(dir, 'memory.jsonl'), undefined, 90, () => NOW, 0.5, true, {
    ...(scopeId === undefined ? {} : { scopeId }), maxFacts: 1,
  });
  try {
    const a = open(' a ');
    const b = open('b');
    a.remember(factOf('same', 'alice uses pnpm', ' a '));
    b.remember(factOf('same', 'bob uses npm'));
    assert.equal(a.update('same', { importance: 2 }), true);
    const both = open();
    assert.equal(both.get('same', 'b')?.importance, 3);
    assert.deepEqual(both.recall('bob', 5, ' a '), []);
    assert.equal(both.recall('bob', 5, 'b').length, 1);
    assert.deepEqual(both.recallAt('bob', 5, { asOfMs: NOW }, 'a'), []);
    assert.equal(both.recallAt('bob', 5, { asOfMs: NOW }, 'b').length, 1);
    assert.equal(a.updateMany([{ id: 'same', patch: { text: 'wrong' } }], 'b'), 0);
    a.remember(factOf('new', 'carol uses yarn'));
    assert.deepEqual(a.temporalRecall('bob', NOW), []);
    assert.equal(b.delete('same'), true);
    assert.deepEqual(open().all().map((entry) => entry.id), ['new']);
    assert.throws(() => open('  '), /作用域/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('更正整笔提交，写失败和未来更正保留当前值，淘汰不能报成功，墓碑允许重写', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-commit-'));
  let fail = false;
  const codec = {
    encode: (line: string) => {
      if (fail) throw new Error('disk offline');
      return line;
    },
    decode: (line: string) => line,
  };
  const open = (maxFacts = 2) => new FileLongTermMemory(join(dir, 'memory.jsonl'), codec, 90, Date.now, 0.5, true, { scopeId: 'a', maxFacts });
  try {
    const store = open();
    const ctx = { sessionId: 's', workspaceRoot: dir };
    const write = async (memory: FileLongTermMemory, fact: string, extras = {}) => {
      const call = { id: 'w', name: 'remember', arguments: { fact, ...extras } };
      const result = await new RememberTool(memory, ' a ').handle(call, ctx);
      return JSON.parse(result.output!) as { stored: boolean; id: string; reason?: string };
    };
    const old = 'service port 7001';
    const fresh = 'service port 7002';
    const initial = await write(store, old, { importance: 5 });
    fail = true;
    await assert.rejects(write(store, fresh), /disk offline/);
    fail = false;
    assert.equal(store.count, 1);
    assert.equal(open().get(initial.id)?.expiresAt, undefined);
    const lost = await write(open(1), fresh, { importance: 1 });
    assert.equal(lost.stored, false);
    assert.equal(lost.reason, 'evicted');
    assert.equal(open().get(initial.id)?.expiresAt, undefined);
    const validAt = new Date(Date.now() + 86400000).toISOString();
    assert.equal((await write(open(1), fresh, { validAt, importance: 5 })).stored, false);
    assert.equal(open().get(initial.id)?.expiresAt, undefined);
    assert.equal((await write(store, fresh, { validAt })).stored, true);
    assert.equal(open().get(initial.id)?.expiresAt, validAt);
    assert.deepEqual(store.recall('port', 5).map((fact) => fact.text), [old]);
    assert.ok(store.tombstone(initial.id));
    assert.equal((await write(store, old, { importance: 5 })).stored, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('旧端口返回的越域记录不进工具结果，历史查询按指定时点过滤', async () => {
  const current = { ...factOf('local', 'local', 'a'), expiresAt: '2020-01-02T00:00:00Z', tombstonedAt: '2020-02-01T00:00:00Z', createdAt: '2019-12-31T00:00:00Z' };
  const other = factOf('other', 'foreign', 'b');
  const port = {
    name: 'legacy', remember: () => {}, recall: () => [other], recallAt: () => [current, other], all: () => [other],
    count: 1, get: () => other, update: () => false, delete: () => false,
  };
  const tool = new RecallTool(port, ' a ');
  const ctx = { sessionId: 's', workspaceRoot: process.cwd() };
  const recall = async (asOf?: string) => (await tool.handle({ name: 'recall', id: 'q', arguments: { query: 'local', asOf } }, ctx)).output!;
  assert.doesNotMatch(await recall(), /foreign/);
  assert.match(await recall('2020-01-01T00:00:00Z'), /local/);
  assert.doesNotMatch(await recall('2020-01-01T00:00:00Z'), /foreign/);
  assert.doesNotMatch(await recall('2020-03-01T00:00:00Z'), /local/);
  const call = { id: 'w', name: 'remember', arguments: { fact: 'service port 7002' } };
  const legacy = { ...port, all: () => [factOf('old', 'service port 7001', 'a')] };
  await assert.rejects(new RememberTool(legacy, 'a').handle(call, ctx), /按作用域更正/);
});
