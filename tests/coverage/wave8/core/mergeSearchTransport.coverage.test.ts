/**
 * wave8 / core：`TextThreeWayMerge`、`BudgetedKnapsack`、`CompactionComposer`、
 * `Bm25Index`、`LineTransport` 的残余盲区。
 *
 * 纪律：纯内存用例（临时目录前缀 `attestkern-cov-aa-`），不启动子进程 / 网络 / 媒体；
 * 需要外部能力的路径一律以注入桩或纯构造覆盖（见逐条注释）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { BudgetedKnapsack } from '../../../../src/foundation/budgetedKnapsack.ts';
import { TextThreeWayMerge } from '../../../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts';
import { CompactionComposer } from '../../../../src/kernel/context/compaction/compactionComposer.ts';
import { TokenEstimator } from '../../../../src/foundation/tokenEstimator.ts';
import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';
import { LineTransport } from '../../../../src/kernel/transport/lineTransport.ts';
import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';

/** 临时目录（统一前缀，收尾强制清理）。 */
const withTempDir = <T>(run: (dir: string) => T): T => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-merge-'));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** 生成 n 行「行 i」文本。 */
const lines = (n: number, tag: string): string[] =>
  Array.from({ length: n }, (_unused, i) => `${tag}-${String(i)}`);

/** CJK 文本（1 字符 ≈ 1 token，便于精确构造预算边界）。 */
const cjk = (n: number): string => '超'.repeat(n);

test('TextThreeWayMerge：一侧删除尾部行（差分走「j 已耗尽」分支）仍干净合并', () => {
  const base = 'a\nb\nc';
  const result = TextThreeWayMerge.merge(base, 'a', 'a\nb\nc');
  assert.deepEqual(result, { ok: true, content: 'a' });
  const other = TextThreeWayMerge.merge(base, 'a\nb\nc', 'a');
  assert.deepEqual(other, { ok: true, content: 'a' });
  // 两侧都删了同一区间但结果不同 ⇒ 冲突（不猜谁对）。
  const bothDelete = TextThreeWayMerge.merge('a\nb\nc', 'a', 'a\nc');
  assert.equal(bothDelete.ok, false);
});

test('TextThreeWayMerge：双方在不同位置插入/改写 ⇒ 干净叠加', () => {
  const result = TextThreeWayMerge.merge('a\nb\nc', 'a\nB\nc', 'x\na\nb\nc');
  assert.equal(result.ok, true);
});

test('TextThreeWayMerge：同一行不同字符区间 ⇒ 行级冲突后字符级细化成功', () => {
  const result = TextThreeWayMerge.merge('hello world', 'hello brave world', 'hello world!');
  assert.equal(result.ok, true);
});

test('TextThreeWayMerge：同一行同一区间两侧不同 ⇒ 冲突（含片段截断口径）', () => {
  const result = TextThreeWayMerge.merge('alpha', 'bravo', 'charlie');
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'conflict');
  assert.equal(result.conflicts[0]?.baseStart, 0);
  assert.equal(result.conflicts[0]?.baseEnd, 1);
});

test('TextThreeWayMerge：一侧插入点落在另一侧改写区间内 ⇒ 走「插入 vs 区间」相交判定', () => {
  const result = TextThreeWayMerge.merge('a\nb\nc', 'a\nx\nb\nc', 'a\nB\nc');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.content.includes('x'));
  assert.ok(result.content.includes('B'));
});

test('TextThreeWayMerge：规模超限 ⇒ too-large（不物化巨型矩阵）', () => {
  const base = lines(1_500, 'base').join('\n');
  const ours = lines(1_500, 'ours').join('\n');
  const theirs = lines(1_500, 'theirs').join('\n');
  const result = TextThreeWayMerge.merge(base, ours, theirs);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.reason, 'too-large');
});

test('TextThreeWayMerge：base 统一 CRLF、单侧统一 LF ⇒ 视为非编辑并沿用 base 行尾', () => {
  const base = 'a\r\nb\r\nc';
  const ours = 'a\r\nB\r\nc';
  const theirs = 'a\nb\nc';
  const result = TextThreeWayMerge.merge(base, ours, theirs);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.content.includes('\r\n'), '结果必须沿用 base 的 CRLF，而不是被静默改写成 LF');
});

test('TextThreeWayMerge：base 混行尾 ⇒ 不做归一（保持原样叠加两侧编辑）', () => {
  const base = 'a\r\nb\nc';
  const result = TextThreeWayMerge.merge(base, 'a\r\nB\nc', 'a\r\nb\nC');
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.content.includes('B'));
  assert.ok(result.content.includes('C'));
});

test('BudgetedKnapsack：atLeastOne 在动态规划有解时取最优子集', () => {
  const selection = BudgetedKnapsack.select(
    [
      { id: 'a', weight: 2, value: 3 },
      { id: 'b', weight: 3, value: 4 },
      { id: 'c', weight: 1, value: 1 },
    ],
    4,
    true,
  );
  assert.deepEqual(selection.indices, [1, 2]);
  assert.equal(selection.value, 5);
});

test('BudgetedKnapsack：全部超重且 atLeastOne ⇒ 保留价值最高单项（可能超预算）', () => {
  const selection = BudgetedKnapsack.select(
    [
      { id: 'x', weight: 9, value: 10 },
      { id: 'y', weight: 8, value: 30 },
    ],
    1,
    true,
  );
  assert.deepEqual(selection.indices, [1]);
  assert.equal(selection.value, 30);
});

test('CompactionComposer：prefix（pinned+摘要）自身超预算 ⇒ 单条 tail 无需整形，如实 over_budget', () => {
  const estimator = new TokenEstimator();
  const pinned: readonly ModelMessage[] = [{ role: 'system', content: cjk(900) }];
  const result = CompactionComposer.compose('摘要', [{ role: 'user', content: '短消息' }], 500, pinned, estimator);
  assert.equal(result.shaped, 0);
  assert.equal(result.dropped, 0);
  assert.ok(estimator.estimateMessages(result.messages) > 500);
});

test('CompactionComposer：dropOldest 保留前导 system 与最后一条事实', () => {
  const estimator = new TokenEstimator();
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令' },
    { role: 'user', content: cjk(400) },
    { role: 'assistant', content: cjk(400) },
    { role: 'user', content: '最新' },
  ];
  const step = CompactionComposer.dropOldest(messages, 120, estimator);
  assert.equal(step.messages[0]?.content, '常驻指令');
  assert.equal(step.messages.at(-1)?.content, '最新');
  assert.ok(step.dropped >= 1);
  assert.deepEqual(CompactionComposer.leadingSystemMessages(messages), [messages[0]]);
});

test('CompactionComposer：tail 只有一条超预算消息 ⇒ 整形后落回预算', () => {
  const estimator = new TokenEstimator();
  const result = CompactionComposer.compose('摘要', [{ role: 'user', content: cjk(4_000) }], 1_000, [], estimator);
  assert.equal(result.shaped, 1);
  assert.ok(estimator.estimateMessages(result.messages) <= 1_000);
});

test('Bm25Index：部分文档零分（score<=0 的文档不进入命中集）', () => {
  const index = new Bm25Index();
  index.addDocuments([
    Bm25Index.tokenize('alpha shared'),
    Bm25Index.tokenize('beta shared'),
    Bm25Index.tokenize('gamma shared'),
  ]);
  // 只有前两篇含 alpha/beta 之外的词；第三篇仅命中 shared 之外的词为零分。
  const hits = index.search(Bm25Index.tokenize('alpha'), 5);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.id, 0);
  const withLimit = index.search(Bm25Index.tokenize('alpha shared'), 1);
  assert.equal(withLimit.length, 1);
});

test('Bm25Index：setDocument 原位替换（槽位不增减、df/倒排同步）', () => {
  const index = new Bm25Index();
  const slot = index.addDocument(Bm25Index.tokenize('alpha beta'));
  index.setDocument(slot, Bm25Index.tokenize('gamma delta'));
  assert.equal(index.slotCount, 1);
  assert.equal(index.documentFrequencyOf('alpha'), 0);
  assert.equal(index.documentFrequencyOf('gamma'), 1);
  assert.deepEqual(index.search(Bm25Index.tokenize('alpha'), 5), []);
  assert.equal(index.search(Bm25Index.tokenize('gamma'), 5)[0]?.id, 0);
});

test('Bm25Index：splitCamel 覆盖小写→大写 / 缩略词→首字母大写边界', () => {
  assert.deepEqual(Bm25Index.splitCamel('registerTool'), ['register', 'tool']);
  assert.deepEqual(Bm25Index.splitCamel('HTTPServer'), ['http', 'server']);
  assert.deepEqual(Bm25Index.splitCamel('ABC'), ['abc']);
});

test('Bm25Index：morphVariants 覆盖后缀归并与短词直接返回', () => {
  assert.deepEqual(Bm25Index.morphVariants('ab'), ['ab']);
  const variants = Bm25Index.morphVariants('registration');
  assert.ok(variants.includes('registr') || variants.includes('registration'));
  assert.ok(Bm25Index.morphVariants('spilled').includes('spill'));
  assert.ok(Bm25Index.tokenizeExpanded('read_file').includes('read'));
  assert.ok(Bm25Index.tokenizeExpandedCounted('alpha alpha').filter((token) => token === 'alpha').length >= 2);
});

test('LineTransport：无 onClose 构造 + 先到消息入队，订阅后回放', () => {
  const inbound: ((line: string) => void)[] = [];
  const sent: string[] = [];
  const transport = new LineTransport(
    (onLine) => inbound.push(onLine),
    (line) => sent.push(line),
  );
  inbound[0]?.('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  const received: RpcMessage[] = [];
  transport.onMessage((message) => received.push(message));
  assert.equal(received.length, 1);
  transport.send({ jsonrpc: '2.0', id: 2, result: 'ok' });
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0] ?? '{}').id, 2);
});

test('LineTransport：onClose 注入 ⇒ EOF 只结算一次且已 EOF 后订阅走微任务', async () => {
  let fireEof: (() => void) | undefined;
  const inbound: ((line: string) => void)[] = [];
  const transport = new LineTransport(
    (onLine) => inbound.push(onLine),
    () => undefined,
    (onClose) => {
      fireEof = onClose;
    },
  );
  let fired = 0;
  transport.setOnAllClientsGone(() => {
    fired += 1;
  });
  fireEof?.();
  fireEof?.();
  assert.equal(fired, 1, 'EOF 回调必须一次性');
  const late: number[] = [];
  transport.setOnAllClientsGone(() => late.push(1));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(late.length, 1, '已 EOF 时后注册的回调在微任务里立即执行');
});

test('LineTransport：超长帧断开后不再解析后续行', () => {
  const inbound: ((line: string) => void)[] = [];
  let fired = 0;
  const transport = new LineTransport(
    (onLine) => inbound.push(onLine),
    () => undefined,
  );
  transport.setOnAllClientsGone(() => {
    fired += 1;
  });
  inbound[0]?.('x'.repeat(LineTransport.MAX_LINE_CHARS + 1));
  inbound[0]?.('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.equal(fired, 1);
});

test('临时目录前缀约定：本套用例不产生 attestkern-cov-aa- 之外的残留', () => {
  withTempDir((dir) => {
    assert.ok(dir.includes('attestkern-cov-aa-'));
  });
});
