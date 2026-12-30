/**
 * 效果日志：intent/result 追加、跨重启对账、幂等/不可幂等分类与坏行 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { EffectJournal, EffectJournalError } from '../../src/kernel/adapters/storage/effectJournal.ts';
import { StepEffectRecorder } from '../../src/kernel/core/loop/stepEffectRecorder.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-effect-'));

const call = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: `call-${name}`,
  name,
  arguments: args,
});

test('R31 旧记录缺参数摘要时不能猜测重放，仅阻断对应副作用，历史字节不变', async () => {
  const path = EffectJournal.pathFor(await workspace(), 'legacy');
  const original = call('shell', { command: 'print' });
  const journal = EffectJournal.open(path);
  journal.recordIntent({
    sessionId: 'legacy', toolCallId: original.id, toolName: original.name, effectClass: 'at_most_once',
    effectId: 'legacy:' + original.id, at: '2026-01-01T00:00:00Z',
  });
  const initial = await readFile(path, 'utf8');
  const restored = EffectJournal.open(path);
  assert.equal(restored.dispatchStatus(original, 'legacy'), 'conflict');
  assert.equal(restored.dispatchStatus({ ...original, id: 'other' }, 'legacy'), 'pending');
  assert.equal(restored.dispatchStatus(call('write_file', { path: 'a' }), 'legacy'), 'fresh');
  assert.equal(restored.dispatchStatus(original, 'new-session'), 'fresh');
  assert.deepEqual(restored.pending('legacy'), journal.pending('legacy'));
  assert.match(restored.pending('legacy')[0]!.digest, /^[0-9a-f]{64}$/u);
  assert.equal(await readFile(path, 'utf8'), initial);
  journal.recordResult('legacy:' + original.id, false);
  assert.throws(() => restored.recordResult('legacy:' + original.id, true), EffectJournalError);
  assert.equal(EffectJournal.open(path).reconcile(original.id, 'legacy').result?.ok, false);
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

test('EffectJournal：session 路径无碰撞、跨实例写锁查重、畸形 JSON 不抛裸 TypeError', async () => {
  const root = await workspace();
  const firstPath = EffectJournal.pathFor(root, 'tenant/a');
  const secondPath = EffectJournal.pathFor(root, 'tenant_a');
  assert.notEqual(firstPath, secondPath, '可读前缀相同也必须由完整 sessionId 哈希区分');
  assert.match(EffectJournal.pathFor(root, 'sess-safe'), /sess-safe\.jsonl$/u, '安全旧 ID 保持路径兼容');

  const first = EffectJournal.open(firstPath);
  const second = EffectJournal.open(firstPath);
  const intent = {
    effectId: 'cross-process-1',
    sessionId: 'tenant/a',
    toolCallId: 'call-1',
    toolName: 'shell',
    effectClass: 'at_most_once' as const,
    at: '2026-12-16T00:00:00.000Z',
  };
  first.recordIntent(intent);
  assert.throws(() => second.recordIntent(intent), EffectJournalError);

  const malformed = join(root, 'malformed.jsonl');
  await writeFile(malformed, 'null\n', 'utf8');
  assert.throws(() => EffectJournal.open(malformed), EffectJournalError);
  const wrongShape = join(root, 'wrong-shape.jsonl');
  await writeFile(wrongShape, `${JSON.stringify({ kind: 'intent', effectId: 'x' })}\n`, 'utf8');
  assert.throws(() => EffectJournal.open(wrongShape), EffectJournalError);
});

test('EffectJournal：torn tombstone 与空行可安全重放，未知 kind 仍 fail-closed', async () => {
  const root = await workspace();
  const path = join(root, 'tombstone.jsonl');
  const intent = {
    kind: 'intent',
    effectId: 'torn-1',
    sessionId: 'sess-tombstone',
    toolCallId: 'call-torn',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  };
  const tombstone = { kind: 'torn', at: '2026-12-16T00:00:01.000Z', bytes: 3 };
  await writeFile(path, ['', JSON.stringify(tombstone), JSON.stringify(intent), ''].join('\n'), 'utf8');
  const reopened = EffectJournal.open(path);
  assert.equal(reopened.entries().length, 1, 'tombstone/空行不得阻断恢复');
  assert.equal(reopened.reconcile('call-torn').state, 'unknown');

  const unknown = join(root, 'unknown-kind.jsonl');
  await writeFile(unknown, '{"kind":"future"}\n', 'utf8');
  assert.throws(() => EffectJournal.open(unknown), /unknown effect entry kind/u);
});

test('EffectJournal：重复 intent 重放跳过；非法 intent/无意图结果 fail-closed', async () => {
  const root = await workspace();
  const path = join(root, 'duplicate-intent.jsonl');
  const intent = {
    kind: 'intent',
    effectId: 'dup-intent',
    sessionId: 'sess-dup-intent',
    toolCallId: 'call-dup-intent',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  };
  await writeFile(path, `${JSON.stringify(intent)}\n${JSON.stringify(intent)}\n`, 'utf8');
  const reopened = EffectJournal.open(path);
  assert.equal(reopened.entries().length, 1);

  const live = EffectJournal.open(join(root, 'live.jsonl'));
  assert.throws(() => live.recordIntent({
    effectId: 'invalid',
    sessionId: '',
    toolCallId: 'call-invalid',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  }), EffectJournalError);
  assert.throws(() => live.recordResult('missing-intent', true), /result without intent/u);
  assert.equal(live.hasResult('missing-intent'), false);
});

test('EffectJournal：跨实例补记 result 与重复 result 都在磁盘上对账', async () => {
  const root = await workspace();
  const path = join(root, 'cross-result.jsonl');
  const first = EffectJournal.open(path);
  const second = EffectJournal.open(path);
  const third = EffectJournal.open(path);
  const intent = {
    effectId: 'cross-result',
    sessionId: 'sess-cross',
    toolCallId: 'call-cross',
    toolName: 'shell',
    effectClass: 'at_most_once' as const,
    idempotencyKey: 'cross-key',
    at: '2026-12-16T00:00:00.000Z',
  };
  first.recordIntent(intent);
  second.recordResult('cross-result', true);
  assert.equal(second.hasResult('cross-result'), true);
  assert.equal(second.reconcile('call-cross').state, 'completed');
  assert.throws(() => third.recordResult('cross-result', false), /duplicate effect result/u);
});

test('EffectJournal：磁盘扫描跳过空行/tombstone，explain 与效果类边界一致', async () => {
  const root = await workspace();
  const path = join(root, 'scan-boundaries.jsonl');
  const watcher = EffectJournal.open(path);
  const tombstone = JSON.stringify({ kind: 'torn', at: '2026-12-16T00:00:01.000Z', bytes: 1 });
  const intent = JSON.stringify({
    kind: 'intent',
    effectId: 'scan-effect',
    sessionId: 'sess-scan',
    toolCallId: 'call-scan',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  });
  await writeFile(path, `\n${tombstone}\n${intent}\n`, 'utf8');
  watcher.recordResult('scan-effect', true);
  assert.equal(watcher.reconcile('call-scan').state, 'completed');

  const plain = EffectJournal.open(join(root, 'explain.jsonl'));
  plain.recordIntent({
    effectId: 'pending-random',
    sessionId: 'sess-explain',
    toolCallId: 'call-explain',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(plain.explain('call-explain'), 'unknown-side-effect');
  assert.equal(plain.explain('none'), undefined);
  assert.equal(EffectJournal.effectClassOf(call('read_file', {})), 'pure');
  assert.equal(EffectJournal.effectClassOf(call('shell', {})), 'at_most_once');
  assert.equal(EffectJournal.effectClassOf(call('write_file', {})), 'idempotent');
});

test('EffectJournal：打开与追加遇外部写锁均 fail-closed', async () => {
  const root = await workspace();
  const openPath = join(root, 'open-locked.jsonl');
  const openLock = new FileLock(openPath, { waitMs: 0, leaseMs: 10_000 });
  assert.equal(openLock.tryAcquire(), true);
  try {
    assert.throws(() => EffectJournal.open(openPath), /effect journal is locked/u);
  } finally {
    openLock.release();
  }

  const appendPath = join(root, 'append-locked.jsonl');
  const journal = EffectJournal.open(appendPath);
  const appendLock = new FileLock(appendPath, { waitMs: 0, leaseMs: 10_000 });
  assert.equal(appendLock.tryAcquire(), true);
  try {
    assert.throws(() => journal.recordIntent({
      effectId: 'locked',
      sessionId: 'sess-locked',
      toolCallId: 'call-locked',
      toolName: 'shell',
      effectClass: 'at_most_once',
      at: '2026-12-16T00:00:00.000Z',
    }), /effect journal is locked/u);
  } finally {
    appendLock.release();
  }
});

test('EffectJournal：超长 detail 的代理对边界不留下半截 UTF-16', async () => {
  const root = await workspace();
  const journal = EffectJournal.open(join(root, 'surrogate.jsonl'));
  journal.recordIntent({
    effectId: 'surrogate',
    sessionId: 'sess-surrogate',
    toolCallId: 'call-surrogate',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  });
  journal.recordResult('surrogate', false, `${'x'.repeat(EffectJournal.MAX_DETAIL_CHARS - 1)}😀tail`);
  const result = journal.entries().find((entry) => entry.kind === 'result' && entry.effectId === 'surrogate');
  assert.ok(result?.kind === 'result');
  assert.equal(result.detail?.includes('\uFFFD'), false);
  assert.match(result.detail ?? '', /effect-journal:truncated/u);
});

test('EffectJournal：内存淘汰后重复 result 仍必须查盘拒绝，且失败不污染内存', async () => {
  const root = await workspace();
  const path = join(root, 'evicted-duplicate.jsonl');
  const lines: string[] = [];
  for (let index = 0; index <= EffectJournal.MAX_COMPLETED_ENTRIES; index += 1) {
    const effectId = `evict-${String(index)}`;
    lines.push(
      JSON.stringify({
        kind: 'intent', effectId, sessionId: 'sess-evict', toolCallId: `call-${String(index)}`,
        toolName: 'shell', effectClass: 'at_most_once', at: '2026-12-16T00:00:00.000Z',
      }),
      JSON.stringify({ kind: 'result', effectId, ok: true, at: '2026-12-16T00:00:01.000Z' }),
    );
  }
  await writeFile(path, `${lines.join('\n')}\n`, 'utf8');
  const journal = EffectJournal.open(path);
  assert.equal(journal.reconcile('call-0').state, 'none', '最旧完成对应已从内存淘汰');
  assert.throws(() => journal.recordResult('evict-0', true), /duplicate effect result/u);
  assert.equal(journal.hasIntent('evict-0'), false, '拒绝写盘后不得把淘汰项重新塞回内存');
  const beforeIntentReplay = journal.entries().length;
  assert.throws(() => journal.recordIntent({
    effectId: 'evict-0',
    sessionId: 'sess-evict',
    toolCallId: 'call-0',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  }), /duplicate effect intent/u, '内存淘汰后重复 intent 仍必须查盘拒绝');
  assert.equal(journal.hasIntent('evict-0'), false, '拒绝 intent 写盘后不得污染内存');
  assert.equal(journal.entries().length, beforeIntentReplay);
  journal.recordIntent({
    effectId: 'evict-new',
    sessionId: 'sess-evict',
    toolCallId: 'call-new',
    toolName: 'shell',
    effectClass: 'at_most_once',
    at: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(journal.hasIntent('evict-new'), true, '未见过的新 effectId 仍可正常追加');
  assert.equal(journal.entries().length, beforeIntentReplay + 1);
});
