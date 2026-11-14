/**
 * VectorStorePort 判据（M72 广度）：端口契约形状 + mock 实现的 upsert/search/remove 语义
 * + 可选 remove 缺省路径（第三方实现可省略）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { VectorRecord, VectorStorePort } from '../../src/contracts/ports/context/vectorStorePort.ts';

/** 内存 mock 实现（最简形态；外部向量库同理实现此端口）。 */
class MockVectorStore implements VectorStorePort {
  public readonly name = 'mock-vector-store';
  private readonly store = new Map<string, readonly number[]>();

  public async upsert(records: readonly VectorRecord[]): Promise<void> {
    for (const record of records) {
      this.store.set(record.id, record.vector);
    }
  }

  public async search(query: readonly number[], k: number): Promise<{ id: string; score: number }[]> {
    const scored = [...this.store.entries()]
      .map(([id, vector]) => ({
        id,
        score: vector.reduce((sum, v, i) => sum + v * (query[i] ?? 0), 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
    return scored;
  }

  public async remove(ids: readonly string[]): Promise<number> {
    let removed = 0;
    for (const id of ids) {
      if (this.store.delete(id)) removed += 1;
    }
    return removed;
  }
}

test('m72-vector-port: upsert/search 语义——幂等写入 + 余弦降序 + k 上界', async () => {
  const store: VectorStorePort = new MockVectorStore();
  await store.upsert([
    { id: 'a', vector: [1, 0, 0] },
    { id: 'b', vector: [0, 1, 0] },
    { id: 'c', vector: [1, 1, 0] },
  ]);
  await store.upsert([{ id: 'a', vector: [0.9, 0.1, 0] }]); // 幂等更新
  const hits = await store.search([1, 0, 0], 2);
  assert.equal(hits.length, 2);
  assert.ok(hits[0]!.score >= hits[1]!.score, '降序'); // c(1,1)·q(1,0)=1 ≥ a(0.9,0.1)·q(1,0)=0.9
});

test('m72-vector-port: 可选 remove——支持删除的实现返回实际删除数', async () => {
  const store: VectorStorePort = new MockVectorStore();
  await store.upsert([{ id: 'x', vector: [1] }, { id: 'y', vector: [2] }]);
  assert.equal(await store.remove!(['x', 'nonexist']), 1);
  const hits = await store.search([1], 10);
  assert.equal(hits.length, 1); // x 已删
  assert.equal(hits[0]?.id, 'y');
});
