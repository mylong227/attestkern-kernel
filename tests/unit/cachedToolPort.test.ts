/**
 * 确定性读缓存判据（M56）：白名单命中、白名单外不缓存、写提交 generation 失效、
 * args 差异不串键、LRU 上限、配置非法值构造即拒。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CachedToolPort } from '../../src/kernel/adapters/tool/cachedToolPort.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall, ToolContext, ToolPort, ToolResult } from '../../src/index.ts';

const context: ToolContext = { sessionId: 'sess-cache' } as ToolContext;

const call = (name: string, args: Record<string, unknown>, id = 'call-1'): ToolCall =>
  ({ id, name, arguments: args }) as ToolCall;

/** 计数工具桩：记录每次真实 execute；可编程失效代次。 */
class CountingTools implements ToolPort {
  public readonly name = 'counting';
  public executions = 0;

  public list(): readonly never[] {
    return [];
  }

  public async execute(c: ToolCall, _context: ToolContext): Promise<ToolResult> {
    this.executions += 1;
    return { callId: c.id, ok: true, output: `result-${String(this.executions)}:${c.name}` };
  }
}

test('CachedToolPort：白名单内同参命中（execute 只跑一次，callId 重写为本次调用）', async () => {
  const inner = new CountingTools();
  const cache = new CachedToolPort(inner, () => 0);
  const first = await cache.execute(call('read_file', { path: 'a.ts' }, 'c1'), context);
  const second = await cache.execute(call('read_file', { path: 'a.ts' }, 'c2'), context);
  assert.equal(inner.executions, 1, 'second call must be served from cache');
  assert.equal(first.callId, 'c1');
  assert.equal(second.callId, 'c2', 'hit rewrites callId to the current call');
  assert.equal(second.output, first.output);
  assert.equal(cache.stats().hits, 1);
});

test('CachedToolPort：白名单外工具永不缓存（写族每次真跑）', async () => {
  const inner = new CountingTools();
  const cache = new CachedToolPort(inner, () => 0);
  await cache.execute(call('write_file', { path: 'a.ts', text: 'x' }, 'c1'), context);
  await cache.execute(call('write_file', { path: 'a.ts', text: 'x' }, 'c2'), context);
  assert.equal(inner.executions, 2, 'write tools must never be cached');
});

test('CachedToolPort：generation 变化 ⇒ 全量失效重读（写提交失效锚点）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cache-'));
  await writeFile(join(root, 'a.txt'), 'v1', 'utf8');
  const coordinator = WorkspaceFileCoordinator.of(root);
  const inner = new CountingTools();
  const cache = new CachedToolPort(inner, () => coordinator.generation);
  await cache.execute(call('read_file', { path: 'a.txt' }, 'c1'), context);
  // 写提交推进 generation ⇒ 缓存全量作废。
  await coordinator.withWrite(join(root, 'a.txt'), async (lease) => {
    await lease.write('v2');
  });
  await cache.execute(call('read_file', { path: 'a.txt' }, 'c2'), context);
  assert.equal(inner.executions, 2, 'generation bump must invalidate the cache');
  assert.ok(cache.stats().invalidations >= 1);
});

test('CachedToolPort：args 差异不串键（同工具不同参数各自缓存）', async () => {
  const inner = new CountingTools();
  const cache = new CachedToolPort(inner, () => 0);
  await cache.execute(call('read_file', { path: 'a.ts' }, 'c1'), context);
  await cache.execute(call('read_file', { path: 'b.ts' }, 'c2'), context);
  assert.equal(inner.executions, 2, 'different args must not share an entry');
});

test('CachedToolPort：ok:false 结果不缓存（错误路径每次如实重跑）', async () => {
  const failing: ToolPort = {
    name: 'counting',
    list: () => [],
    execute: async (c) => ({ callId: c.id, ok: false, error: 'boom' }),
  };
  const cache = new CachedToolPort(failing, () => 0);
  await cache.execute(call('read_file', { path: 'a.ts' }, 'c1'), context);
  await cache.execute(call('read_file', { path: 'a.ts' }, 'c2'), context);
  assert.equal(cache.stats().hits, 0, 'failures must not be cached');
});

test('CachedToolPort：LRU 上限淘汰最久未用；maxEntries 非法构造即 RangeError', async () => {
  const inner = new CountingTools();
  const cache = new CachedToolPort(inner, () => 0, { maxEntries: 2 });
  for (const key of ['a', 'b', 'c']) {
    await cache.execute(call('read_file', { path: `${key}.ts` }, `c-${key}`), context);
  }
  assert.equal(cache.stats().entries, 2, 'LRU cap respected');
  assert.throws(
    () => new CachedToolPort(inner, () => 0, { maxEntries: 0 }),
    (error: unknown) => error instanceof RangeError,
  );
});
