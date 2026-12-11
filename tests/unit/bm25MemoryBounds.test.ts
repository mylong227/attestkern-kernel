/**
 * 会话检索索引必须有界（2026-11-10 内存审计回归）。
 *
 * 背景：`Bm25MemoryIndex` 是组合根的**进程级共享**检索后端，`SessionRecorder` 会把每个
 * 会话的 user / assistant / tool_result 文本持续索引进来。旧实现只在回卷时 `remove`，
 * 正常运行下 `docs` 只增不减 ⇒ 长驻服务（多会话、长会话）堆占用随会话总量单调增长。
 *
 * 本文件钉住四条不变量：
 *  A. 条数预算：任意时刻 `size ≤ maxDocs`（单条超预算例外见 D）；
 *  B. 字符预算：任意时刻 `chars ≤ maxChars`（同上例外）；
 *  C. FIFO 淘汰后**下标与命中仍对齐**：最新文档可命中、被淘汰文档不再命中、旧 id 重新
 *     索引按新文档加入（不得命中错文档）；
 *  D. 诚实边界：单条文档自身超字符预算时至少保留它（不能把自己也丢掉导致索引全空）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import type { RetrievalDoc } from '../../src/contracts/ports/retrieval/retrievalDoc.ts';

/** 造一条会话文档。 */
const docOf = (id: string, text: string, sessionId = 'sess-bounds'): RetrievalDoc => ({
  id,
  sessionId,
  seq: 0,
  role: 'user',
  text,
  ts: new Date().toISOString(),
});

test('条数预算：持续索引不超上限，最旧文档被 FIFO 淘汰且最新仍可命中', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 10, maxChars: 10_000_000 });
  for (let i = 0; i < 100; i += 1) {
    retrieval.index(docOf(`evt-${String(i)}`, `alpha${String(i)} 内容`));
    assert.ok(retrieval.size <= 10, `size 必须 ≤ 10（实际 ${String(retrieval.size)}）`);
  }
  assert.ok(retrieval.evictions > 0, '超限后必须有淘汰记录');
  assert.equal(retrieval.search('alpha0', 5).length, 0, '最旧文档应已被淘汰');
  const newest = retrieval.search('alpha99', 5);
  assert.equal(newest.length, 1, '最新文档必须可命中');
  assert.equal(newest[0]?.doc.id, 'evt-99');
});

test('字符预算：正文总字符数不超上限（批量淘汰摊还）', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 1000, maxChars: 1000 });
  const body = 'x'.repeat(100);
  for (let i = 0; i < 50; i += 1) {
    retrieval.index(docOf(`chars-${String(i)}`, `${body} token${String(i)}`));
    assert.ok(
      retrieval.chars <= 1000,
      `chars 必须 ≤ 1000（实际 ${String(retrieval.chars)}）`,
    );
  }
  assert.ok(retrieval.size < 50, '字符预算必须真的丢弃旧文档');
});

test('淘汰后下标重排：旧 id 重新索引不得命中错文档', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 3, maxChars: 10_000_000 });
  retrieval.index(docOf('old', 'zetaonly 旧结论'));
  retrieval.index(docOf('mid', 'betaonly 中间结论'));
  retrieval.index(docOf('new', 'gammaonly 新结论'));
  // 再入两条把 old/mid 挤出预算。
  retrieval.index(docOf('newer', 'deltaonly 更新结论'));
  retrieval.index(docOf('newest', 'epsilononly 最新结论'));
  assert.equal(retrieval.search('zetaonly', 5).length, 0, '被淘汰文档不得再命中');

  // 重新索引同一 id：positions 若未随数组重排就会指向别人的槽位。
  retrieval.index(docOf('old', 'omegaonly 重新写入'));
  const hits = retrieval.search('omegaonly', 5);
  assert.equal(hits.length, 1, '重新索引后必须可命中');
  assert.equal(hits[0]?.doc.id, 'old', '命中必须指向重新写入的文档，而不是错位槽位');
});

test('remove 与预算共存：删除后位置表仍一致，剩余文档可检索', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 5, maxChars: 10_000_000 });
  for (let i = 0; i < 12; i += 1) {
    retrieval.index(docOf(`rm-${String(i)}`, `sigma${String(i)} 保留`));
  }
  const alive = retrieval.search('sigma11', 5);
  assert.equal(alive.length, 1);
  const removedId = alive[0]?.doc.id ?? '';
  const before = retrieval.size;
  assert.equal(retrieval.remove([removedId]), 1);
  assert.equal(retrieval.size, before - 1, 'remove 必须真的移除一条');
  assert.equal(retrieval.search('sigma11', 5).length, 0, '被 remove 的文档不得再命中');
});

test('诚实边界：单条文档自身超字符预算时至少保留它（不把索引清空）', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 10, maxChars: 10 });
  retrieval.index(docOf('huge', 'hugeoverflow '.repeat(10)));
  assert.equal(retrieval.size, 1, '单条超预算文档必须保留');
  assert.ok(retrieval.chars > 10, '此时允许超预算（文档正文已存在于事件流）');
  assert.equal(retrieval.search('hugeoverflow', 5).length, 1, '保留的超大文档仍可检索');
});

test('upsert 更新正文：字符记账随正文长度差调整', () => {
  const retrieval = new Bm25MemoryIndex({ maxDocs: 10, maxChars: 1_000_000 });
  retrieval.index(docOf('up', 'a'.repeat(100)));
  assert.equal(retrieval.chars, 100);
  retrieval.index(docOf('up', 'a'.repeat(40)));
  assert.equal(retrieval.size, 1, '同 id 更新不增文档');
  assert.equal(retrieval.chars, 40, '字符记账必须按新旧正文长度差调整');
});
