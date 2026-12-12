/**
 * 效果日志：intent/result 追加、跨重启对账、幂等/不可幂等分类与坏行 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { EffectJournal, EffectJournalError } from '../../src/kernel/core/effectJournal.ts';
import { StepEffectRecorder } from '../../src/kernel/core/loop/stepEffectRecorder.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-effect-'));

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

test('大日志流式重放：不因体积拒绝 resume，内存只保留未完成项与最近完成对（2026-11-10）', async () => {
  const root = await workspace();
  const path = EffectJournal.pathFor(root, 'sess-large');
  const lines: string[] = [];
  const total = EffectJournal.MAX_COMPLETED_ENTRIES + 500;
  for (let i = 0; i < total; i += 1) {
    const effectId = `e-${String(i)}`;
    const toolCallId = `call-${String(i)}`;
    lines.push(
      JSON.stringify({
        kind: 'intent',
        effectId,
        sessionId: 'sess-large',
        toolCallId,
        toolName: 'shell',
        effectClass: 'at_most_once',
        at: '2026-11-09T00:00:00.000Z',
      }),
      JSON.stringify({
        kind: 'result',
        effectId,
        ok: true,
        at: '2026-11-09T00:00:01.000Z',
      }),
    );
  }
  // 最后留一条未完成 intent：resume 对账必须看到它。
  lines.push(
    JSON.stringify({
      kind: 'intent',
      effectId: 'e-unfinished',
      sessionId: 'sess-large',
      toolCallId: 'call-unfinished',
      toolName: 'shell',
      effectClass: 'at_most_once',
      at: '2026-11-09T00:00:02.000Z',
    }),
  );
  await mkdir(join(root, '.attestkern', 'effects'), { recursive: true });
  await writeFile(path, `${lines.join('\n')}\n`, 'utf8');

  const reloaded = EffectJournal.open(path);
  assert.equal(reloaded.reconcile('call-unfinished').state, 'unknown', '未完成 intent 必须保留');
  assert.ok(
    reloaded.entries().length <= EffectJournal.MAX_COMPLETED_ENTRIES * 2 + 1,
    `内存条目必须有界（实际 ${String(reloaded.entries().length)}）`,
  );
});

test('R4/p13-1：超大 detail 在写侧截断 ⇒ 会话可 resume（不再永久失败）', async () => {
  const root = await workspace();
  const path = EffectJournal.pathFor(root, 'sess-huge-detail');
  const journal = EffectJournal.open(path);
  journal.recordIntent({
    effectId: 'e-huge',
    sessionId: 'sess-huge-detail',
    toolCallId: 'call-huge',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-11-09T00:00:00.000Z',
  });
  // 1.5 M 字符的失败文本：旧实现整段落盘 ⇒ result 行 >1 MiB ⇒ 下次 open 永久抛错。
  journal.recordResult('e-huge', false, 'e'.repeat(1_500_000));
  const raw = await readFile(path, 'utf8');
  for (const line of raw.split('\n').filter((entry) => entry !== '')) {
    assert.ok(
      Buffer.byteLength(line, 'utf8') < EffectJournal.MAX_LINE_BYTES,
      `单行必须低于读侧上限（实际 ${String(Buffer.byteLength(line, 'utf8'))} 字节）`,
    );
  }
  const reloaded = EffectJournal.open(path);
  assert.equal(reloaded.reconcile('call-huge').state, 'completed', '重开必须成功（resume 可达）');
  const result = reloaded
    .entries()
    .find((entry) => entry.kind === 'result' && entry.effectId === 'e-huge');
  assert.ok(result !== undefined && result.kind === 'result');
  assert.ok(
    (result.detail ?? '').length <= EffectJournal.MAX_DETAIL_CHARS + 64,
    'detail 必须有界（含截断标注）',
  );
  assert.match(result.detail ?? '', /effect-journal:truncated/u, '截断必须显式标注，不静默丢上下文');
});

test('R4/p13-1：重放容忍重复条目（去重键有界导致的二次写入不再砖死会话）', async () => {
  const root = await workspace();
  const path = EffectJournal.pathFor(root, 'sess-dup');
  await mkdir(join(root, '.attestkern', 'effects'), { recursive: true });
  const intent = {
    kind: 'intent',
    effectId: 'e-dup',
    sessionId: 'sess-dup',
    toolCallId: 'call-dup',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-11-09T00:00:00.000Z',
  };
  const result = { kind: 'result', effectId: 'e-dup', ok: true, at: '2026-11-09T00:00:01.000Z' };
  await writeFile(
    path,
    [JSON.stringify(intent), JSON.stringify(result), JSON.stringify(result)].join('\n') + '\n',
    'utf8',
  );
  const reloaded = EffectJournal.open(path);
  assert.equal(reloaded.reconcile('call-dup').state, 'completed');
  assert.equal(reloaded.entries().length, 2, '重复行跳过而不是判死');
  // 写 API 的防双写语义不变：同 process 内重复 result 仍抛错。
  assert.throws(() => reloaded.recordResult('e-dup', true), EffectJournalError);
});

test('R4/p13-2：edit 走 FILE_WRITE_TOOL_NAMES ⇒ idempotent 且 intent 带幂等键', async () => {
  const root = await workspace();
  const journal = EffectJournal.open(EffectJournal.pathFor(root, 'sess-edit'));
  assert.equal(EffectJournal.effectClassOf(call('edit', { path: 'a.ts' })), 'idempotent');
  const recorder = new StepEffectRecorder(journal);
  const effectId = recorder.begin(call('edit', { path: 'a.ts' }), 'sess-edit');
  assert.ok(effectId !== undefined);
  const intent = journal.entries().find((entry) => entry.kind === 'intent' && entry.effectId === effectId);
  assert.ok(intent !== undefined && intent.kind === 'intent');
  assert.equal(typeof intent.idempotencyKey, 'string', 'edit 必须带幂等键（旧实现无，崩溃后只能 unknown）');
  assert.equal(journal.reconcile('call-edit').state, 'retry_safe');
});
