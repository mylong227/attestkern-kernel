import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { AgUiConformanceVerifier, type AgUiSchemaBaseline } from '../../src/agui.ts';

const baseline = JSON.parse(readFileSync('defaults/ag-ui-conformance-baseline.json', 'utf8')) as AgUiSchemaBaseline;
const sha = baseline.tarballSha256;
const stream = [
  { type: 'RUN_STARTED', threadId: 't', runId: 'r' },
  { type: 'TEXT_MESSAGE_START', messageId: 'm', role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: 'hi' },
  { type: 'TEXT_MESSAGE_END', messageId: 'm' },
  { type: 'RUN_FINISHED', threadId: 't', runId: 'r' },
];

test('AG-UI 官方 1.0 基线：31 事件、钉住 @ag-ui/core 1.0.5 tarball 摘要', () => {
  assert.equal(baseline.vendor, '@ag-ui/core');
  assert.equal(baseline.version, '1.0.5');
  assert.match(baseline.tarballSha256, /^[a-f0-9]{64}$/u);
  assert.equal(baseline.eventTypes.length, 31);
  assert.equal(new Set(baseline.eventTypes).size, 31);
  assert.ok(baseline.eventTypes.includes('TEXT_MESSAGE_START'));
  assert.ok(baseline.eventTypes.includes('RUN_FINISHED'));
});

test('Schema 优先：合法事件流放行，未知事件类型即红', () => {
  const passed = AgUiConformanceVerifier.verify(baseline, sha, stream);
  assert.equal(passed.conformant, true, JSON.stringify(passed.reasons));
  assert.equal(passed.eventCount, 5);
  const unknown = AgUiConformanceVerifier.verify(baseline, sha, [
    ...stream.slice(0, 2), { type: 'MADE_UP_EVENT' }, ...stream.slice(2),
  ]);
  assert.equal(unknown.conformant, false);
  assert.deepEqual(unknown.unknownTypes, ['MADE_UP_EVENT']);
  assert.ok(unknown.reasons.includes('UNKNOWN_EVENT_TYPE'));
});

test('SHA-256 drift：官方包摘要变化即红', () => {
  const drift = AgUiConformanceVerifier.verify(baseline, 'f'.repeat(64), stream);
  assert.equal(drift.conformant, false);
  assert.ok(drift.reasons.includes('SCHEMA_DRIFT'));
});

test('conformance stream：RUN_STARTED 首且唯一、终事件末且唯一', () => {
  const noStart = AgUiConformanceVerifier.verify(baseline, sha, stream.slice(1));
  assert.ok(noStart.reasons.includes('RUN_START_NOT_FIRST'));
  assert.ok(noStart.reasons.includes('RUN_START_COUNT'));
  const noEnd = AgUiConformanceVerifier.verify(baseline, sha, stream.slice(0, -1));
  assert.ok(noEnd.reasons.includes('RUN_END_NOT_LAST'));
  assert.ok(noEnd.reasons.includes('RUN_END_COUNT'));
  const twoEnds = AgUiConformanceVerifier.verify(baseline, sha, [...stream, { type: 'RUN_ERROR' }]);
  assert.ok(twoEnds.reasons.includes('RUN_END_COUNT'));
  assert.equal(AgUiConformanceVerifier.verify(baseline, sha, []).reasons.includes('EMPTY_STREAM'), true);
  assert.equal(AgUiConformanceVerifier.verify(null, sha, stream).conformant, false);
});

test('R44 并行工具逐 ID 配对，乱序、缺失、重复结果和空 ID 全部拒绝', () => {
  const call = (id: string) => ['START', 'ARGS', 'END', 'RESULT'].map(key => ({
    type: 'TOOL_CALL_' + key, toolCallId: id,
  }));
  const [a, args, end, result] = call('a');
  const check = (events: readonly unknown[]) =>
    AgUiConformanceVerifier.verify(baseline, sha, [stream[0], ...events, stream.at(-1)]);
  assert.equal(check([a, ...call('b'), args, args, end, result]).conformant, true);
  for (const events of [
    [a, end], [a, result, end], [a, a], [a, end, args, result], [args], [result],
    [a, end, result, result], [{ type: 'TOOL_CALL_START' }], call(' '), [a, ...call('b')],
  ]) assert.deepEqual(check(events).reasons, ['TOOL_CALL_SEQUENCE']);
  for (const value of [null, 1, {}, { type: 'TOOL_CALL_START', toolCallId: 3 }]) {
    assert.equal(check([value]).conformant, false);
  }
});
