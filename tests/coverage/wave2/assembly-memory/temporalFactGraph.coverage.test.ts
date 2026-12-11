/**
 * 覆盖补测：`adapters/memory/temporalFactGraph.ts`（记忆时间图：抽取投影 / 时间有效性 / 巩固）。
 *
 * 全部确定性：注入 `nowMs` 与 ISO 时间，不读墙钟；无 IO、无 env。
 * 边界（与类注释一致）：只认英文/符号算子；同 subject+predicate 单值取代；图是派生索引。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TemporalFactGraph } from '../../../../src/kernel/adapters/memory/temporalFactGraph.ts';
import type { MemoryFact } from '../../../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const T1 = Date.parse('2026-02-01T00:00:00.000Z');
const T2 = Date.parse('2026-03-01T00:00:00.000Z');

const factOf = (id: string, text: string, extra: Partial<MemoryFact> = {}): MemoryFact => ({
  id,
  text,
  importance: 3,
  createdAt: '2026-01-01T00:00:00.000Z',
  sessionId: 'session',
  source: 'tool',
  ...extra,
});

test('ingest：可解析事实建卡（主语/谓词/宾语归一化，validFrom 取 createdAt）', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('f1', 'The User uses pnpm'), T0);
  const card = graph.cardOf('f1');
  assert.ok(card !== undefined);
  assert.equal(card.subject, 'user');
  assert.equal(card.predicate, 'use');
  assert.equal(card.object, 'pnpm');
  assert.equal(card.validFrom, T0);
  assert.equal(card.validTo, undefined);
  assert.equal(card.trust, 'trusted');
  assert.equal(card.expiresAt, undefined);
  assert.equal(graph.size(), 1);
});

test('ingest：不可解析 / 归一化后同侧为空 / 同侧相同 ⇒ 不建边；同 id 旧卡被摘除', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('f1', 'user uses pnpm'), T0);
  assert.equal(graph.size(), 1);
  graph.ingest(factOf('f1', 'no operator here'), T0);
  assert.equal(graph.size(), 0, '文本已不可解析 ⇒ 旧卡必须摘除');
  graph.ingest(factOf('f2', '-> pnpm'), T0);
  assert.equal(graph.cardOf('f2'), undefined, '主语为空不建边');
  graph.ingest(factOf('f3', 'pnpm -> pnpm'), T0);
  assert.equal(graph.cardOf('f3'), undefined, '两侧相同不建边');
  graph.ingest(factOf('f4', '项目使用 pnpm'), T0);
  assert.equal(graph.cardOf('f4'), undefined, '中文关系句抽不出（有意的失败方向）');
});

test('ingest：createdAt / expiresAt 非法时的回退与丢弃', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('bad', 'user is admin', { createdAt: 'not-a-date' }), T1);
  assert.equal(graph.cardOf('bad')?.validFrom, T1, 'createdAt 不可解析时回退 ingest 时刻');
  graph.ingest(factOf('exp', 'user is owner', { expiresAt: '2026-02-01T00:00:00.000Z' }), T0);
  assert.equal(graph.cardOf('exp')?.expiresAt, T1);
  graph.ingest(factOf('expBad', 'user is guest', { expiresAt: 'garbage' }), T0);
  assert.equal(graph.cardOf('expBad')?.expiresAt, undefined, 'expiresAt 不可解析 ⇒ 视为无失效时间');
  graph.ingest(factOf('untrusted', 'user is risky', { trust: 'untrusted' }), T0);
  assert.equal(graph.cardOf('untrusted')?.trust, 'untrusted');
});

test('ingest：同 subject+predicate 的新事实关闭旧边（单值取代）', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('old', 'user prefers vim', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  graph.ingest(factOf('new', 'user prefers emacs', { createdAt: '2026-02-01T00:00:00.000Z' }), T1);
  assert.equal(graph.cardOf('old')?.validTo, T1, '旧边的 validTo 置为新边的 validFrom');
  assert.equal(graph.cardOf('new')?.validTo, undefined);
  const atT1 = graph.recall('user', T1);
  assert.deepEqual(atT1.map((hit) => hit.factId), ['new'], 'validTo 到点后旧边不再参与召回');
  assert.equal(graph.activeSize(T1), 1);
  assert.equal(graph.size(), 2);
});

test('ingest：validFrom 更晚的既有边不被较早的新边取代', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('future', 'user is admin', { createdAt: '2026-03-01T00:00:00.000Z' }), T2);
  graph.ingest(factOf('past', 'user is guest', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  assert.equal(graph.cardOf('future')?.validTo, undefined, 'validFrom 晚于新边者保持打开');
  assert.equal(graph.cardOf('past')?.validTo, undefined);
});

test('rebuild：清空后按事实顺序重放（不依赖墙钟）', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('stale', 'user uses vim'), T0);
  graph.rebuild(
    [
      factOf('a', 'user uses pnpm', { createdAt: '2026-01-01T00:00:00.000Z' }),
      factOf('b', 'user uses vite', { createdAt: '2026-02-01T00:00:00.000Z' }),
    ],
    T2,
  );
  assert.equal(graph.size(), 2);
  assert.equal(graph.cardOf('stale'), undefined);
  assert.deepEqual(
    graph.cards().map((card) => card.factId),
    ['a', 'b'],
    '重建后保持持久化顺序',
  );
  assert.equal(graph.cardOf('a')?.validTo, T1);
});

test('remove：有卡 true / 无卡 false', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('f1', 'user uses pnpm'), T0);
  assert.equal(graph.remove('f1'), true);
  assert.equal(graph.remove('f1'), false);
  assert.equal(graph.size(), 0);
});

test('recall：空查询 / 纯符号返回空；无重合度不命中', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('f1', 'user uses pnpm'), T0);
  assert.deepEqual(graph.recall('', T0), []);
  assert.deepEqual(graph.recall('   ', T0), []);
  assert.deepEqual(graph.recall('!!!', T0), []);
  assert.deepEqual(graph.recall('kubernetes', T0), []);
});

test('recall：按命中分降序，同分按 factId 字典序（确定性）', () => {
  const graph = new TemporalFactGraph();
  // 不同主语的两条同分事实：不依赖未来事实提前可见或被取代版本同时活跃。
  graph.ingest(factOf('b', 'team uses pnpm', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  graph.ingest(factOf('a', 'user uses pnpm', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  graph.ingest(factOf('c', 'user is admin', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  const hits = graph.recall('uses pnpm', T0);
  assert.deepEqual(hits.slice(0, 2).map((hit) => hit.factId), ['a', 'b'], '同分按 factId 字典序');
  assert.ok(hits.every((hit, index) => index === 0 || (hits[index - 1]?.score ?? 0) >= hit.score));
});

test('recall：expiresAt 到点的卡不参与召回', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(
    factOf('exp', 'user uses legacy', {
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-02-01T00:00:00.000Z',
    }),
    T0,
  );
  assert.equal(graph.recall('user uses legacy', T0).length, 1);
  assert.equal(graph.recall('user uses legacy', T1).length, 0, '到点即失效（<= 口径）');
});

test('consolidate：过期关闭 + 重复组合并 + 默认剪除 + 统计', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('a', 'user uses pnpm', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  graph.ingest(factOf('b', 'user uses pnpm', { createdAt: '2026-02-01T00:00:00.000Z' }), T1);
  graph.ingest(
    factOf('c', 'user is guest', {
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-02-01T00:00:00.000Z',
    }),
    T0,
  );
  const report = graph.consolidate(T2);
  assert.equal(report.before, 3);
  assert.equal(report.expired, 1, 'expiresAt 已到点的边计 expired');
  assert.equal(report.merged, 1, '同 s+p+o 的重复边只留最新');
  assert.equal(report.pruned, 2, '关闭的 a（被取代）+ 过期的 c 被剪除');
  assert.equal(report.after, 1);
  assert.equal(report.active, 1);
  assert.equal(graph.cardOf('b')?.factId, 'b');
});

test('consolidate：keepClosed 保留关闭边；二次巩固不重复计 expired（closeIfOpen 幂等）', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(
    factOf('exp', 'user is guest', {
      createdAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-02-01T00:00:00.000Z',
    }),
    T0,
  );
  const first = graph.consolidate(T2, { keepClosed: true });
  assert.equal(first.expired, 1);
  assert.equal(first.pruned, 0);
  assert.equal(first.after, 1);
  assert.equal(first.active, 0);
  const second = graph.consolidate(T2, { keepClosed: true });
  assert.equal(second.expired, 0, '已关闭的卡不覆盖 validTo、不重复计数');
  assert.equal(second.pruned, 0);
});

test('consolidate：空图返回全零统计', () => {
  assert.deepEqual(new TemporalFactGraph().consolidate(T0), {
    before: 0,
    after: 0,
    merged: 0,
    expired: 0,
    pruned: 0,
    active: 0,
  });
});

test('size / activeSize / cards / cardOf：快照与计数口径', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('f1', 'user uses pnpm', { createdAt: '2026-01-01T00:00:00.000Z' }), T0);
  graph.ingest(factOf('f2', 'user is admin', { createdAt: '2026-03-01T00:00:00.000Z' }), T0);
  assert.equal(graph.size(), 2);
  assert.equal(graph.activeSize(T0), 1);
  assert.equal(graph.cards().length, 2);
  assert.equal(graph.cardOf('missing'), undefined);
  graph.ingest(factOf('f3', 'user uses vim', { createdAt: '2026-02-01T00:00:00.000Z' }), T0);
  assert.equal(graph.activeSize(T2), 2, '被 f3 取代的 f1 不再活跃（f2/f3 仍活跃）');
});

test('时间定位：当前召回不得提前暴露未来事实', () => {
  const graph = new TemporalFactGraph();
  graph.ingest(factOf('future', 'user is admin', { createdAt: '2026-03-01T00:00:00.000Z' }), T0);
  assert.equal(graph.cardOf('future')?.validFrom, T2);
  assert.equal(graph.recall('user', T0).length, 0, '尚未生效或记录的事实不能进入当前上下文');
  assert.equal(graph.recall('user', T2).length, 1);
});

test('R10 双时态：validAt 定生效时刻（回落 createdAt），recordedAt 独立记录得知时刻', () => {
  const graph = new TemporalFactGraph();
  // 事实 3 月生效、4 月 1 日才被内核记录（迟到信息：recordedAt > validAt 是常态）。
  graph.ingest(factOf('late', 'user uses pnpm', {
    validAt: '2026-03-01T00:00:00.000Z',
    recordedAt: '2026-04-01T00:00:00.000Z',
    createdAt: '2026-04-01T00:00:00.000Z',
  }), T0);
  const card = graph.cardOf('late');
  assert.ok(card !== undefined);
  assert.equal(card.validFrom, T2, '生效时刻取 validAt');
  assert.equal(card.recordedAt, Date.parse('2026-04-01T00:00:00.000Z'), '得知时刻取 recordedAt');
});

test('迟到更正不得改写当时认知，固化剪枝和重建均保留历史答案', () => {
  const graph = new TemporalFactGraph();
  const old = factOf('old', 'project uses npm', { createdAt: '2026-01-01T00:00:00Z', validAt: '2026-01-01T00:00:00Z', recordedAt: '2026-01-01T00:00:00Z' });
  const next = factOf('next', 'project uses pnpm', { createdAt: '2026-04-01T00:00:00Z', validAt: '2026-02-01T00:00:00Z', recordedAt: '2026-04-01T00:00:00Z' });
  graph.ingest(old); graph.ingest(next);
  const march = Date.parse('2026-03-01T00:00:00Z'); const may = Date.parse('2026-05-01T00:00:00Z');
  assert.deepEqual(graph.recallAt('project', march, march).map((hit) => hit.factId), ['old']);
  assert.deepEqual(graph.recallAt('project', march, may).map((hit) => hit.factId), ['next']);
  graph.consolidate(may);
  assert.deepEqual(graph.recallAt('project', march, march).map((hit) => hit.factId), ['old']);
  graph.rebuild([old, next]);
  assert.deepEqual(graph.recallAt('project', march, march).map((hit) => hit.factId), ['old']);
});

test('R10 时点召回：recallAt 过滤「当时未生效」与「内核当时未知」两类穿越', () => {
  const graph = new TemporalFactGraph();
  // f1：2 月生效、3 月才记录。f2：3 月生效、3 月记录。
  graph.ingest(factOf('f1', 'user uses pnpm', {
    validAt: '2026-02-01T00:00:00.000Z',
    recordedAt: '2026-03-01T00:00:00.000Z',
    createdAt: '2026-03-01T00:00:00.000Z',
  }), T0);
  graph.ingest(factOf('f2', 'user is admin', {
    validAt: '2026-03-01T00:00:00.000Z',
    recordedAt: '2026-03-01T00:00:00.000Z',
    createdAt: '2026-03-01T00:00:00.000Z',
  }), T0);
  const feb = Date.parse('2026-02-15T00:00:00.000Z');
  // 2 月中旬：f1 已为真但内核 3 月才知道 ⇒ 不得穿越；f2 尚未为真 ⇒ 过滤。
  assert.equal(graph.recallAt('pnpm', feb).length, 0, '「当时未知」不得入选');
  assert.equal(graph.recallAt('admin', feb).length, 0, '「当时未生效」不得入选');
  // 3 月之后：两条都可见（recallAt 等价于 recall）。
  assert.equal(graph.recallAt('pnpm', T2).length, 1);
  assert.equal(graph.recallAt('admin', T2).length, 1);
  // 知识时刻独立于时点：查询 2 月时点、但给 3 月的认知面 ⇒ f1 可见（审计重建形态）。
  assert.equal(graph.recallAt('pnpm', feb, T2).length, 1);
  // recall(now) 口径不变：当前时钟两条都在。
  assert.equal(graph.recall('pnpm', T2).length, 1);
});
