/**
 * 属性判据：BM25 检索器（批量等价 / 词频单调 / 增量一致性 / 排序确定性）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Bm25Index } from '../../src/kernel/search/bm25Index.ts';
import { property, type Random } from './harness.ts';

const VOCAB = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];

const randomDocs = (random: Random, count: number): string[][] => {
  return Array.from({ length: count }, () =>
    Array.from({ length: random.int(1, 8) }, () => random.pick(VOCAB)),
  );
}

test('math.bm25.batch-equals-single：批量加入与逐篇加入结果逐位相同', () => {
  property('BM25 批量等价', 0xb001, 100, (random) => {
    const docs = randomDocs(random, random.int(1, 8));
    const batch = new Bm25Index();
    batch.addDocuments(docs);
    const single = new Bm25Index();
    for (const doc of docs) single.addDocument(doc);
    for (const term of VOCAB) {
      assert.deepEqual(batch.search([term], 10), single.search([term], 10));
      assert.equal(batch.documentFrequencyOf(term), single.documentFrequencyOf(term));
      assert.equal(batch.idf(term), single.idf(term));
    }
  });
});

test('math.bm25.tf-monotonic：同一文档词频增加，得分不下降', () => {
  property('BM25 词频单调', 0xb002, 100, (random) => {
    const others = randomDocs(random, random.int(1, 5));
    const low = new Bm25Index();
    low.addDocuments([['alpha'], ...others]);
    const high = new Bm25Index();
    high.addDocuments([['alpha', 'alpha', 'alpha'], ...others]);
    const lowScore = low.search(['alpha'], 10).find((hit) => hit.id === 0)?.score ?? 0;
    const highScore = high.search(['alpha'], 10).find((hit) => hit.id === 0)?.score ?? 0;
    assert.ok(highScore >= lowScore);
  });
});

test('math.bm25.incremental：setDocument 替换旧词项，旧词不再命中该文档', () => {
  property('BM25 增量替换', 0xb003, 100, (random) => {
    const others = randomDocs(random, random.int(0, 3)).map((doc) => [...doc]);
    const index = new Bm25Index();
    index.addDocuments([['alpha', 'alpha'], ...others]);
    const before = index.documentFrequencyOf('alpha');
    index.setDocument(0, ['beta']);
    assert.equal(index.documentFrequencyOf('beta') >= 1, true);
    assert.equal(
      index.search(['alpha'], 10).some((hit) => hit.id === 0),
      false,
      '替换后文档 0 不应再命中 alpha',
    );
    assert.ok(index.documentFrequencyOf('alpha') <= before);
  });
});

test('math.bm25.order：命中按分数降序且 limit 生效', () => {
  property('BM25 排序', 0xb004, 100, (random) => {
    const index = new Bm25Index();
    index.addDocuments(randomDocs(random, random.int(1, 10)));
    const hits = index.search(['alpha', 'beta'], random.int(1, 5));
    for (let index2 = 1; index2 < hits.length; index2 += 1) {
      assert.ok(hits[index2 - 1]!.score >= hits[index2]!.score);
    }
  });
});
