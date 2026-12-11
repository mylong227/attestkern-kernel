/**
 * 覆盖补测：`adapters/memory/processRewardStore.ts`（步骤级奖励账本 + 校准统计）。
 *
 * 用真实临时目录（前缀 `attestkern-cov-k-`）覆盖：写入/读取、形状守卫逐字段拒绝、
 * Brier / Mann-Whitney AUC（含平局）/ lift、无 noul 与单类样本的 NaN 诚实值、
 * Laplace 平滑先验、有界上限。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { ProcessRewardStore } from '../../../../src/kernel/adapters/memory/processRewardStore.ts';
import type { StepRewardSample } from '../../../../src/contracts/ports/memory/processReward/stepRewardSample.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-k-reward-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const sample = (overrides: Partial<StepRewardSample> = {}): StepRewardSample => ({
  sessionId: 's1',
  toolName: 'shell',
  targets: ['src/a.ts'],
  noul: 0.8,
  passed: true,
  exitCode: 0,
  at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('record/stats：空账本 ⇒ 零样本 / NaN 校准值（不伪造数字）', async () => {
  const store = new ProcessRewardStore(await tempRoot());
  const stats = await store.stats();
  assert.equal(stats.samples, 0);
  assert.equal(stats.passes, 0);
  assert.equal(stats.passRate, 0);
  assert.equal(stats.withNoul, 0);
  assert.ok(Number.isNaN(stats.brier));
  assert.ok(Number.isNaN(stats.auc));
  assert.ok(Number.isNaN(stats.lift));
});

test('record：targets 被复制、noul 缺省时不写入字段（文件内容可复核）', async () => {
  const root = await tempRoot();
  const path = join(root, 'rewards.jsonl');
  const store = new ProcessRewardStore(root, { path });
  const targets = ['a', 'b'];
  await store.record(sample({ targets, noul: undefined }));
  targets.push('mutated-after-record');
  const raw = await readFile(path, 'utf8');
  const row = JSON.parse(raw.trim()) as Record<string, unknown>;
  assert.deepEqual(row['targets'], ['a', 'b']);
  assert.equal('noul' in row, false);
});

test('record/stats：Brier / AUC / lift / passRate 的精确值', async () => {
  const store = new ProcessRewardStore(await tempRoot());
  await store.record(sample({ noul: 0.9, passed: true }));
  await store.record(sample({ noul: 0.8, passed: true }));
  await store.record(sample({ noul: 0.2, passed: false, exitCode: 1 }));
  await store.record(sample({ noul: 0.1, passed: false, exitCode: null }));
  const stats = await store.stats();
  assert.equal(stats.samples, 4);
  assert.equal(stats.passes, 2);
  assert.equal(stats.passRate, 0.5);
  assert.equal(stats.withNoul, 4);
  assert.ok(Math.abs(stats.brier - 0.025) < 1e-12, `brier=${String(stats.brier)}`);
  assert.equal(stats.auc, 1);
  assert.ok(Math.abs(stats.lift - 0.7) < 1e-12, `lift=${String(stats.lift)}`);
});

test('stats：AUC 平局记 0.5', async () => {
  const store = new ProcessRewardStore(await tempRoot());
  await store.record(sample({ noul: 0.5, passed: true }));
  await store.record(sample({ noul: 0.5, passed: false, exitCode: 1 }));
  const stats = await store.stats();
  assert.equal(stats.auc, 0.5);
  assert.equal(stats.lift, 0);
});

test('stats：只有一类样本 ⇒ auc/lift 为 NaN；无 noul ⇒ brier 为 NaN', async () => {
  const onlyPass = new ProcessRewardStore(await tempRoot());
  await onlyPass.record(sample({ noul: 0.9, passed: true }));
  const passStats = await onlyPass.stats();
  assert.ok(Number.isNaN(passStats.auc));
  assert.ok(Number.isNaN(passStats.lift));
  assert.ok(Math.abs(passStats.brier - 0.01) < 1e-12);

  const noNoul = new ProcessRewardStore(await tempRoot());
  await noNoul.record(sample({ noul: undefined, passed: true }));
  const noNoulStats = await noNoul.stats();
  assert.equal(noNoulStats.withNoul, 0);
  assert.ok(Number.isNaN(noNoulStats.brier));
  assert.ok(Number.isNaN(noNoulStats.auc));
  assert.ok(Number.isNaN(noNoulStats.lift));
});

test('stats：非有限 noul（Infinity 经 JSON 往返）视为无 noul', async () => {
  const root = await tempRoot();
  const path = join(root, 'rewards.jsonl');
  // JSON.parse('1e999') ⇒ Infinity：形状守卫放行（typeof number），统计层按「非有限」排除。
  const rows = [
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":null,"at":"t1","noul":1e999}',
    '{"toolName":"shell","targets":["a"],"passed":false,"exitCode":1,"at":"t2"}',
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":0,"at":"t3","noul":0.5}',
  ];
  await writeFile(path, `${rows.join('\n')}\n`, 'utf8');
  const store = new ProcessRewardStore(root, { path });
  const stats = await store.stats();
  assert.equal(stats.samples, 3);
  assert.equal(stats.withNoul, 1);
});

test('predict：按工具名的 Laplace 平滑通过率；无样本 0.5', async () => {
  const store = new ProcessRewardStore(await tempRoot());
  await store.record(sample({ toolName: 'shell', passed: true }));
  await store.record(sample({ toolName: 'shell', passed: true }));
  await store.record(sample({ toolName: 'shell', passed: false, exitCode: 1 }));
  assert.ok(Math.abs((await store.predict('shell')) - 0.6) < 1e-12);
  assert.equal(await store.predict('unknown-tool'), 0.5);
});

test('read：坏行与形状不符的行全部跳过（isSample 逐字段守卫）', async () => {
  const root = await tempRoot();
  const path = join(root, 'rewards.jsonl');
  const badRows = [
    'not json',
    'null',
    '"string"',
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":null,"at":"t","sessionId":1}',
    '{"targets":["a"],"passed":true,"exitCode":null,"at":"t"}',
    '{"toolName":"shell","targets":"a","passed":true,"exitCode":null,"at":"t"}',
    '{"toolName":"shell","targets":["a",1],"passed":true,"exitCode":null,"at":"t"}',
    '{"toolName":"shell","targets":["a"],"passed":"yes","exitCode":null,"at":"t"}',
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":"0","at":"t"}',
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":null,"at":1}',
    '{"toolName":"shell","targets":["a"],"passed":true,"exitCode":null,"at":"t","noul":"0.5"}',
    JSON.stringify(sample({ at: 'valid' })),
  ];
  await writeFile(path, `${badRows.join('\n')}\n`, 'utf8');
  const store = new ProcessRewardStore(root, { path });
  const stats = await store.stats();
  assert.equal(stats.samples, 1, '只有最后一条形状合法');
  assert.equal(stats.passes, 1);
});

test('有界：maxEntries 非法（0）钳到 1；只保留最后一条', async () => {
  const root = await tempRoot();
  const path = join(root, 'rewards.jsonl');
  const store = new ProcessRewardStore(root, { path, maxEntries: 0 });
  await store.record(sample({ at: 'first', passed: false, noul: 0.1 }));
  await store.record(sample({ at: 'second', passed: true, noul: 0.9 }));
  const stats = await store.stats();
  assert.equal(stats.samples, 1);
  assert.equal(stats.passes, 1);
  const raw = await readFile(path, 'utf8');
  assert.match(raw, /"at":"second"/);
});

test('默认路径：<workspace>/.attestkern/step-rewards.jsonl', async () => {
  const root = await tempRoot();
  const store = new ProcessRewardStore(root);
  await store.record(sample());
  const raw = await readFile(join(root, '.attestkern', 'step-rewards.jsonl'), 'utf8');
  assert.match(raw, /"toolName":"shell"/);
});
