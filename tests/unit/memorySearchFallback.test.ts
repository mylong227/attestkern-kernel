/**
 * memory_search 的存档回退（2026-11-10 信息保全）。
 *
 * 索引是进程级有界缓存：按预算淘汰后，**指定会话**的旧历史必须仍能检索到 ——
 * 事件存档是事实源，`memory_search` 在索引命中不足时从存档补齐。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/contracts/ports/runtime/event.ts';
import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { MemorySearchTool } from '../../src/kernel/adapters/tool/memory/memorySearchTool.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';

/** 造一条 user 事件。 */
const eventOf = (seq: number, content: string): SessionEvent => ({
  id: `e-${String(seq)}`,
  type: 'user',
  sessionId: 'sess-fallback',
  timestamp: new Date(seq).toISOString(),
  seq,
  payload: { content },
});

test('索引淘汰旧文档后：指定会话检索从存档回退，旧信息仍可召回', async () => {
  const storage = new MemoryStorage();
  const events = [
    eventOf(1, '早期结论：部署必须保留 old-anchor-token 与回滚步骤'),
    ...Array.from({ length: 50 }, (_, i) => eventOf(i + 2, `后续内容 ${String(i)}`)),
  ];
  await storage.save('sess-fallback', events);
  const index = new Bm25MemoryIndex({ maxDocs: 5, maxChars: 10_000_000 });
  for (const event of events) {
    index.index({
      id: event.id,
      sessionId: event.sessionId,
      seq: event.seq ?? 0,
      role: 'user',
      text: String((event.payload as { content?: string }).content ?? ''),
      ts: event.timestamp,
    });
  }
  assert.equal(index.search('old-anchor-token', 5, 'sess-fallback').length, 0, '旧文档应已被淘汰');

  const tool = new MemorySearchTool(index, storage);
  const result = await tool.handle(
    {
      id: 'call-search',
      name: 'memory_search',
      arguments: { query: 'old-anchor-token 回滚', session: 'sess-fallback', limit: 3 },
    },
    { sessionId: 'sess-fallback', workspaceRoot: process.cwd() },
  );
  assert.equal(result.ok, true);
  const parsed = JSON.parse(result.output ?? '{}') as {
    count: number;
    results: { sessionId: string; text: string }[];
  };
  assert.ok(parsed.count > 0, '存档回退必须返回命中');
  assert.ok(
    parsed.results.some((hit) => hit.text.includes('old-anchor-token')),
    '旧信息必须可召回（不得因索引淘汰而丢失）',
  );
  assert.ok(parsed.count <= 3, 'limit 必须生效');
});

test('未给 session 时不做全库回退（保持有界/确定性）', async () => {
  const storage = new MemoryStorage();
  await storage.save('sess-x', [eventOf(1, '唯一事实 unique-xyz')]);
  const index = new Bm25MemoryIndex({ maxDocs: 5 });
  const tool = new MemorySearchTool(index, storage);
  const result = await tool.handle(
    { id: 'c', name: 'memory_search', arguments: { query: 'unique-xyz' } },
    { sessionId: 'sess-x', workspaceRoot: process.cwd() },
  );
  const parsed = JSON.parse(result.output ?? '{}') as { count: number };
  assert.equal(parsed.count, 0, '无 session 时只查索引（不静默全库扫描）');
});
