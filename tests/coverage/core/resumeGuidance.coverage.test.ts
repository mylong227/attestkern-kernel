/**
 * 覆盖率补测（域 D / core）：`ResumeGuidance`。
 *
 * 覆盖目标：只认**已成功执行**的写类调用、按 callId 配对、目标摘要白名单字段、
 * 空白折叠与 80 字符截断、去重保序与末 10 条上限。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { ResumeGuidance } from '../../../src/kernel/core/resumeGuidance.ts';

/** 造一条会话事件（只填 ResumeGuidance 会读的字段）。 */
const eventOf = (type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `evt-${type}-${String(Math.random())}`,
  type,
  sessionId: 'sess-resume',
  timestamp: '2026-12-06T00:00:00.000Z',
  payload,
});

test('空事件流：只有引导正文，无「已执行清单」后缀', () => {
  const text = ResumeGuidance.build([]);
  assert.match(text, /【续跑】/u);
  assert.doesNotMatch(text, /已成功执行的写类调用/u);
});

test('只列已成功的写类调用，读类/失败/缺字段一律不算', () => {
  const events = [
    eventOf('tool_call', { callId: 'c1', name: 'write_file', args: { path: 'src/a.ts' } }),
    eventOf('tool_call', { callId: 'c2', name: 'read_file', args: { path: 'src/b.ts' } }),
    eventOf('tool_call', { name: 'edit', args: { path: 'src/c.ts' } }),
    eventOf('tool_call', { callId: 'c4', args: { path: 'src/d.ts' } }),
    eventOf('tool_call', { callId: 'c5', name: 'shell', args: { command: 'npm test' } }),
    eventOf('tool_result', { callId: 'c1', ok: true }),
    eventOf('tool_result', { callId: 'c2', ok: true }),
    eventOf('tool_result', { callId: 'c5', ok: false }),
    eventOf('tool_result', { ok: true }),
    eventOf('tool_result', { callId: 'unknown', ok: true }),
    eventOf('assistant', 'done'),
  ];
  const text = ResumeGuidance.build(events);
  assert.ok(text.includes('- write_file src/a.ts'));
  assert.ok(!text.includes('read_file'));
  assert.ok(!text.includes('npm test'));
  assert.ok(!text.includes('unknown'));
});

test('目标摘要：字段白名单、空白折叠与 80 字符截断', () => {
  const longPath = `src/${'x'.repeat(100)}.ts`;
  const events = [
    eventOf('tool_call', { callId: 'a', name: 'edit', args: { file_path: '  src/\n a.ts  ' } }),
    eventOf('tool_call', { callId: 'b', name: 'apply_patch', args: { command: `  git   commit  ${'y'.repeat(90)}` } }),
    eventOf('tool_call', { callId: 'c', name: 'write_file', args: { path: longPath } }),
    eventOf('tool_call', { callId: 'd', name: 'shell', args: { unknownKey: 'z' } }),
    eventOf('tool_call', { callId: 'e', name: 'shell', args: { path: '   ' } }),
    eventOf('tool_call', { callId: 'f', name: 'shell' }),
    eventOf('tool_result', { callId: 'a', ok: true }),
    eventOf('tool_result', { callId: 'b', ok: true }),
    eventOf('tool_result', { callId: 'c', ok: true }),
    eventOf('tool_result', { callId: 'd', ok: true }),
    eventOf('tool_result', { callId: 'e', ok: true }),
    eventOf('tool_result', { callId: 'f', ok: true }),
  ];
  const text = ResumeGuidance.build(events);
  // 空白折叠成单空格。
  assert.ok(text.includes('- edit src/ a.ts'));
  assert.ok(text.includes('...'));
  // 没有可识别参数时只列工具名。
  assert.ok(text.includes('- shell'));
});

test('去重保序且只保留最近 10 条', () => {
  const events: SessionEvent[] = [];
  for (let index = 0; index < 14; index += 1) {
    events.push(
      eventOf('tool_call', { callId: `c${String(index)}`, name: 'write_file', args: { path: `src/${String(index)}.ts` } }),
    );
  }
  // 第一条重复写同一文件，去重后仍只出现一次。
  events.push(eventOf('tool_call', { callId: 'dup', name: 'write_file', args: { path: 'src/0.ts' } }));
  for (let index = 0; index < 14; index += 1) {
    events.push(eventOf('tool_result', { callId: `c${String(index)}`, ok: true }));
  }
  events.push(eventOf('tool_result', { callId: 'dup', ok: true }));
  const text = ResumeGuidance.build(events);
  const lines = text.split('\n').filter((line) => line.startsWith('- '));
  assert.equal(lines.length, 10);
  // 末 10 条 = src/4.ts .. src/13.ts（src/0.ts 已被重复项吞并到最前）。
  assert.ok(lines.at(-1)?.includes('src/13.ts'));
  assert.ok(!lines.some((line) => line.includes('src/1.ts')));
});
