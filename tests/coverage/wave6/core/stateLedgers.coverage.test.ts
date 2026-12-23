/**
 * 覆盖补测（wave6 / 小状态账本）：
 *  - `core/effectJournal.ts`：坏行/未知 kind/重复条目 fail-closed、reconcile 四态、
 *    幂等键与效果类、已完成对内存淘汰、路径清洗；
 *  - `core/turnFailureLedger.ts`：签名归一化、同签名判定、清除、512 会话有界淘汰。
 *
 * 临时目录 `attestkern-cov-u-` 前缀，测试后清理。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { EffectJournal } from '../../../../src/kernel/adapters/storage/effectJournal.ts';
import { TurnFailureLedger } from '../../../../src/kernel/core/turnFailureLedger.ts';
import type { EffectIntent } from '../../../../src/contracts/ports/runtime/effectJournal/effectIntent.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';

const intentOf = (effectId: string, overrides: Partial<EffectIntent> = {}): EffectIntent => ({
  effectId,
  sessionId: 'sess-cov',
  toolCallId: `call-${effectId}`,
  toolName: 'write_file',
  effectClass: 'idempotent',
  idempotencyKey: 'key-1',
  at: '2026-01-01T00:00:00.000Z',
  ...overrides,
}) as unknown as EffectIntent;

test('EffectJournal：写入/重开回放；重复 intent/result 与无 intent 结果都 fail-closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-effects-'));
  try {
    const path = join(root, 'nested', 'effects.jsonl');
    const journal = EffectJournal.open(path);
    journal.recordIntent(intentOf('e1'));
    assert.equal(journal.hasIntent('e1'), true);
    assert.throws(() => journal.recordIntent(intentOf('e1')), /duplicate effectId/u);
    assert.throws(() => journal.recordResult('missing', true), /result without intent/u);
    journal.recordResult('e1', false, '写失败');
    assert.throws(() => journal.recordResult('e1', true), /duplicate effect result/u);
    assert.equal(journal.hasResult('e1'), true);
    assert.equal(journal.entries().length, 2);

    const reopened = EffectJournal.open(path);
    assert.equal(reopened.hasIntent('e1'), true);
    assert.equal(reopened.reconcile('call-e1').state, 'completed');
    assert.equal(reopened.explain('call-e1'), 'completed-without-result');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('EffectJournal：坏行 / 未知 kind 在打开时 fail-closed；重复条目重放跳过（R4/p13-1 契约变更）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-effects-bad-'));
  try {
    const bad = join(root, 'bad.jsonl');
    await writeFile(bad, '{not json}\n', 'utf8');
    assert.throws(() => EffectJournal.open(bad), /malformed effect journal/u);

    const unknown = join(root, 'unknown.jsonl');
    await writeFile(unknown, `${JSON.stringify({ kind: 'bogus' })}\n`, 'utf8');
    assert.throws(() => EffectJournal.open(unknown), /unknown effect entry kind/u);

    // 契约变更（R4/p13-1）：重复条目在**重放**侧跳过并告警，不再判死——内存去重键有界，
    // 超长会话淘汰较早完成对后可能写出二次 result；重放 fatal 会让会话永久无法 resume。
    const duplicated = join(root, 'dup.jsonl');
    const line = JSON.stringify({ kind: 'intent', ...intentOf('e-dup') });
    await writeFile(duplicated, `${line}\n${line}\n`, 'utf8');
    const dedupedIntent = EffectJournal.open(duplicated);
    assert.equal(dedupedIntent.entries().length, 1, '重复 intent 跳过（会话可 resume）');
    assert.equal(dedupedIntent.hasIntent('e-dup'), true);

    const duplicatedResult = join(root, 'dup-result.jsonl');
    const intentLine = JSON.stringify({ kind: 'intent', ...intentOf('e-dup-result') });
    const resultLine = JSON.stringify({ kind: 'result', effectId: 'e-dup-result', ok: true, at: '2026-01-01T00:00:00.000Z' });
    await writeFile(duplicatedResult, `${intentLine}\n${resultLine}\n${resultLine}\n`, 'utf8');
    const dedupedResult = EffectJournal.open(duplicatedResult);
    assert.equal(dedupedResult.entries().length, 2, '重复 result 跳过（保留一 intent 一 result）');
    assert.equal(dedupedResult.reconcile('call-e-dup-result').state, 'completed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('EffectJournal.reconcile：none / unknown / retry_safe / completed 四态与 explain', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-effects-reconcile-'));
  try {
    const journal = EffectJournal.open(join(root, 'effects.jsonl'));
    assert.deepEqual(journal.reconcile('nope'), { state: 'none' });
    assert.equal(journal.explain('nope'), undefined);

    journal.recordIntent(intentOf('idem'));
    assert.equal(journal.reconcile('call-idem').state, 'retry_safe');
    assert.equal(journal.explain('call-idem'), 'retry-safe-idempotent');

    journal.recordIntent(intentOf('once', { effectClass: 'at_most_once', idempotencyKey: undefined }));
    assert.equal(journal.reconcile('call-once').state, 'unknown');
    assert.equal(journal.explain('call-once'), 'unknown-side-effect');

    journal.recordResult('idem', true);
    assert.equal(journal.reconcile('call-idem').state, 'completed');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('EffectJournal：效果类映射与幂等键；pathFor 清洗会话 id', () => {
  const read: ToolCall = { id: 'c1', name: 'read_file', arguments: {} };
  const write: ToolCall = { id: 'c2', name: 'write_file', arguments: {} };
  const shell: ToolCall = { id: 'c3', name: 'shell', arguments: {} };
  assert.equal(EffectJournal.effectClassOf(read), 'pure');
  assert.equal(EffectJournal.effectClassOf(write), 'idempotent');
  assert.equal(EffectJournal.effectClassOf(shell), 'at_most_once');
  assert.match(EffectJournal.idempotencyKeyOf(write), /^[0-9a-f]{64}$/u);
  assert.match(
    EffectJournal.pathFor('/ws', 'a/b c'),
    /[\\/]\.attestkern[\\/]effects[\\/]a_b_c-[0-9a-f]{16}\.jsonl$/u,
  );
  assert.equal(EffectJournal.pathFor('/ws', 'safe-id'), join('/ws', '.attestkern', 'effects', 'safe-id.jsonl'));
});

test('EffectJournal：已完成对超过 2048 条时淘汰最旧（内存有界）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-effects-evict-'));
  try {
    // 淘汰语义验证的是 open() 重放路径（= resume 场景）：一次性写满 2050 对再重放。
    // 旧写法逐条 recordIntent/recordResult，4100 次 appendSync+fsync 在 Win32 上
    // 耗时 77–115s，逼近 120s 超时线并与 forks 并发抢资源形成长期 flaky。
    const path = join(root, 'effects.jsonl');
    const lines: string[] = [];
    for (let index = 0; index < 2050; index += 1) {
      lines.push(JSON.stringify({ kind: 'intent', ...intentOf(`e${index}`, { toolCallId: `c${index}` }) }));
      lines.push(JSON.stringify({ kind: 'result', effectId: `e${index}`, ok: true, at: '2026-01-01T00:00:00.000Z' }));
    }
    await writeFile(path, `${lines.join('\n')}\n`, 'utf8');
    const journal = EffectJournal.open(path);
    assert.equal(journal.hasIntent('e0'), false);
    assert.equal(journal.hasIntent('e2049'), true);
    assert.equal(journal.entries().length, 2 * 2048);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('TurnFailureLedger：签名归一化、同签名判定、清除与 512 会话有界淘汰', () => {
  const ledger = new TurnFailureLedger();
  assert.equal(ledger.signatureOf('  BUILD   FAILED\nline  '), 'build failed line');
  assert.equal(ledger.sameAsLast('s', 'sig'), false);
  ledger.record('s', 'sig');
  assert.equal(ledger.sameAsLast('s', 'sig'), true);
  ledger.record('s', 'sig2');
  assert.equal(ledger.sameAsLast('s', 'sig'), false);
  ledger.clear('s');
  assert.equal(ledger.sameAsLast('s', 'sig2'), false);

  for (let index = 0; index < 513; index += 1) {
    ledger.record(`session-${index}`, 'sig');
  }
  assert.equal(ledger.sameAsLast('session-0', 'sig'), false, '最旧会话必须被淘汰');
  assert.equal(ledger.sameAsLast('session-512', 'sig'), true);
});
