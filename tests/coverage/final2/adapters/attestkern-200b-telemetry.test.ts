/**
 * cov-200b / telemetry 残余缺口：坏行解析（fail-soft）与摘要投影的 payload 形态穷举。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { ReadonlyTraceReader } from '../../../../src/kernel/adapters/telemetry/readonlyTraceReader.ts';
import { SessionEventReader } from '../../../../src/kernel/adapters/telemetry/sessionEventReader.ts';

const eventOf = (type: SessionEvent['type'], payload: unknown, seq: number): SessionEvent => ({
  id: `e${String(seq)}`,
  type,
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  seq,
  payload,
});

test('SessionEventReader：空行 / 坏 JSON / 非对象 / 缺字段一律跳过（fail-soft）', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-telemetry-'));
  try {
    const lines = [
      '',
      'not-json',
      'null',
      '42',
      '{"timestamp":"2026-01-01T00:00:00.000Z"}',
      '{"type":"user"}',
      '{"type":"","timestamp":"2026-01-01T00:00:00.000Z"}',
      '{"type":"user","timestamp":"2026-01-01T00:00:00.000Z","payload":"ok"}',
    ];
    writeFileSync(join(directory, 'session-1.jsonl'), `${lines.join('\n')}\n`);

    const events = await new SessionEventReader(directory).load('session-1');
    assert.equal(events.length, 1);
    assert.equal(events[0]?.type, 'user');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('ReadonlyTraceReader：摘要投影覆盖 string / 对象字段缺失 / 非 string·object 形态', () => {
  const events: SessionEvent[] = [
    eventOf('user', null, 0),
    eventOf('assistant', 'plain text payload', 1),
    eventOf('tool_call', { tool: 'read_file', callId: 'c1', error: 'boom' }, 2),
    eventOf('tool_result', {}, 3),
    eventOf('system', 42, 4),
  ];
  const reader = new ReadonlyTraceReader(() => events);
  const summaries = reader.recent(10).map((entry) => entry.summary);

  assert.deepEqual(summaries, [
    'system',
    'tool_result',
    'tool_call · read_file · c1 · boom',
    'assistant: plain text payload',
    'user',
  ]);
});
