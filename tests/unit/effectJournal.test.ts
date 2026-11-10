/**
 * 效果日志：intent/result 追加、跨重启对账、幂等/不可幂等分类与坏行 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdtemp, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { EffectJournal, EffectJournalError } from '../../src/kernel/core/effectJournal.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'omni-effect-'));

const call = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: `call-${name}`,
  name,
  arguments: args,
});

test('EffectJournal：intent/result 跨重启对账；幂等类可重试', async () => {
  const root = await workspace();
  const path = EffectJournal.pathFor(root, 'sess-1');
  const journal = EffectJournal.open(path);
  const intent = {
    effectId: 'e-1',
    sessionId: 'sess-1',
    toolCallId: 'call-write_file',
    toolName: 'write_file',
    effectClass: EffectJournal.effectClassOf(call('write_file', { path: 'a.ts' })),
    idempotencyKey: EffectJournal.idempotencyKeyOf(call('write_file', { path: 'a.ts' })),
    at: '2026-11-09T00:00:00.000Z',
  };
  journal.recordIntent(intent);
  assert.equal(journal.reconcile('call-write_file').state, 'retry_safe');
  assert.equal(journal.explain('call-write_file'), 'retry-safe-idempotent');
  journal.recordResult('e-1', true);
  assert.equal(journal.reconcile('call-write_file').state, 'completed');
  assert.equal(journal.explain('call-write_file'), 'completed-without-result');

  const reloaded = EffectJournal.open(path);
  assert.equal(reloaded.reconcile('call-write_file').state, 'completed');
  assert.equal(reloaded.entries().length, 2);
});

test('EffectJournal：不可幂等 intent 无 result ⇒ unknown；无 intent ⇒ none', async () => {
  const root = await workspace();
  const journal = EffectJournal.open(EffectJournal.pathFor(root, 'sess-2'));
  journal.recordIntent({
    effectId: 'e-2',
    sessionId: 'sess-2',
    toolCallId: 'call-shell',
    toolName: 'shell',
    effectClass: EffectJournal.effectClassOf(call('shell', { command: 'rm -rf /tmp/x' })),
    at: '2026-11-09T00:00:00.000Z',
  });
  assert.equal(journal.reconcile('call-shell').state, 'unknown');
  assert.equal(journal.reconcile('missing').state, 'none');
  assert.equal(journal.explain('missing'), undefined);
});

test('EffectJournal：重复 intent/result 与坏行均 fail-closed', async () => {
  const root = await workspace();
  const path = EffectJournal.pathFor(root, 'sess-3');
  const journal = EffectJournal.open(path);
  journal.recordIntent({
    effectId: 'e-3',
    sessionId: 'sess-3',
    toolCallId: 'call-3',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-11-09T00:00:00.000Z',
  });
  assert.throws(
    () =>
      journal.recordIntent({
        effectId: 'e-3',
        sessionId: 'sess-3',
        toolCallId: 'call-3',
        toolName: 'shell',
        effectClass: 'at_most_once',
        at: '2026-11-09T00:00:00.000Z',
      }),
    EffectJournalError,
  );
  journal.recordResult('e-3', false, 'boom');
  assert.throws(() => journal.recordResult('e-3', true), EffectJournalError);

  const broken = join(root, 'broken.jsonl');
  await writeFile(broken, '{not-json}\n', 'utf8');
  assert.throws(() => EffectJournal.open(broken), EffectJournalError);
});

test('日志超字节上限：open 在整读之前 fail-closed（2026-11-10 内存审计）', async () => {
  const root = await workspace();
  const huge = join(root, 'huge.jsonl');
  await writeFile(huge, '', 'utf8');
  await truncate(huge, EffectJournal.MAX_BYTES + 1);
  assert.throws(
    () => EffectJournal.open(huge),
    (error: unknown) =>
      error instanceof EffectJournalError && /too large/u.test(error.message),
  );
});
