/**
 * ContextAssembler 投影判据（2026-12-11 去拷贝改造）：逐字节一致 + 复用安全。
 *
 * 改造动机：`build` 每步对**全量事件**做 `[...events]`、对**全量消息**做两次
 * `[...messages]`。事件日志由 recorder 的冻结快照提供（只读且不可变），这两份拷贝是
 * O(N)/O(M) 冗余。现在：
 *  - 事件数组按只读引用进缓存（起点用单独的 `eventCount`，同数组追加也不会漏事件）；
 *  - 返回的消息数组直接进缓存（复用路径只做**一次**浅拷贝作为工作副本）。
 *
 * 判据要求：上述改动**不改变投影语义与顺序**。这里用两类断言钉住：
 *  1. 黄金串（在改造前的 HEAD 实现上生成）逐字节相等；
 *  2. 逐步追加（走缓存复用路径）与一次性全量重建（不走缓存）逐字节相等。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { ContextAssembler } from '../../src/kernel/context/contextAssembler.ts';
import { ContextBreakdownEstimator } from '../../src/kernel/core/turn/contextBreakdownEstimator.ts';

/** 黄金投影（在改造前的 HEAD 实现上实测生成；顺序、字段与字节都不许变）。 */
const GOLDEN =
  '[{"role":"system","content":"fixed-fragment"},' +
  '{"role":"system","content":"dynamic-fragment"},' +
  '{"role":"system","content":"fixed-system"},' +
  '{"role":"user","content":"hello","images":[{"mediaType":"image/png","data":"AA=="}],"files":[]},' +
  '{"role":"assistant","content":"answer-1","reasoningContent":"think-1","thinking":{"text":"think-1"}},' +
  '{"role":"assistant","content":"","toolCalls":[{"id":"c1","name":"read_file","arguments":{"path":"a.ts"},' +
  '"thoughtSignature":"ts-1","thinkingSignature":"ts-1"}],"reasoningContent":"","thinking":{"text":""}},' +
  '{"role":"tool","content":"file-body","toolCallId":"c1"},' +
  '{"role":"user","content":"[工具读取的文件附件] shot.png","files":[{"name":"shot.png","mediaType":"image/png","data":"AA=="}]},' +
  '{"role":"user","content":"next"},' +
  '{"role":"user","content":"[上一回合的实际改动 diff]\\ndiff --git a/x b/x\\n+1"},' +
  '{"role":"system","content":"visible-system"},' +
  '{"role":"user","content":"[系统] 回到检查点"},' +
  '{"role":"user","content":"[系统] 工具调用（r1）被用户拒绝：不要重试同一调用，改用其他方式推进任务。"},' +
  '{"role":"assistant","content":"answer-2","reasoningContent":"","thinking":{"text":"","signature":"sig-2"},' +
  '"reasoningSignature":"sig-2"},' +
  '{"role":"assistant","content":"","toolCalls":[{"id":"c2","name":"glob","arguments":{"pattern":"*.ts"}}],' +
  '"reasoningContent":"","thinking":{"text":""}},' +
  '{"role":"tool","content":"工具执行失败: boom","toolCallId":"c2"}]';

/** 构造事件（payload 形状与 EventFactory 落地口径一致）。 */
const eventOf = (
  id: string,
  type: SessionEvent['type'],
  payload: unknown,
): SessionEvent => ({
  id,
  type,
  sessionId: 'golden',
  timestamp: '2026-12-11T00:00:00.000Z',
  payload,
});

/** 覆盖全部投影分支的事件序列（系统/用户/思考/助手/工具轮/diff/回滚/恢复/未知）。 */
const sessionEvents = (): SessionEvent[] => [
  eventOf('e1', 'system', { content: 'fixed-system' }),
  eventOf('e2', 'user', {
    content: 'hello',
    images: [{ mediaType: 'image/png', data: 'AA==' }],
    files: [],
  }),
  eventOf('e3', 'reasoning', { content: 'think-1' }),
  eventOf('e4', 'assistant', { content: 'answer-1' }),
  eventOf('e5', 'tool_call', {
    callId: 'c1',
    name: 'read_file',
    args: { path: 'a.ts' },
    thoughtSignature: 'ts-1',
  }),
  eventOf('e6', 'tool_result', {
    callId: 'c1',
    ok: true,
    output: 'file-body',
    files: [{ name: 'shot.png', mediaType: 'image/png', data: 'AA==' }],
  }),
  eventOf('e7', 'user', { content: 'next' }),
  eventOf('e8', 'turn_diff', { diff: 'diff --git a/x b/x\n+1' }),
  eventOf('e9', 'system', { content: 'ATTESTKERN_COMPACTION_V1 upTo=1 hash=x' }),
  eventOf('e10', 'system', { content: 'ATTESTKERN_RETRIEVAL_V1 audit' }),
  eventOf('e11', 'system', { content: 'visible-system' }),
  eventOf('e12', 'rollback', { note: '回到检查点' }),
  eventOf('e13', 'turn_resumed', { requestId: 'r1', action: 'deny' }),
  eventOf('e14', 'assistant', { content: 'answer-2', reasoningSignature: 'sig-2' }),
  eventOf('e15', 'turn_diff', { diff: '   ' }),
  // 未知事件类型（EventType 是闭合枚举；装配器必须忽略而不是投影）。
  eventOf('e16', 'usage' as SessionEvent['type'], { x: 1 }),
  eventOf('e17', 'tool_call', { callId: 'c2', name: 'glob', args: { pattern: '*.ts' } }),
  eventOf('e18', 'tool_result', { callId: 'c2', ok: false, error: 'boom' }),
];

/** 与黄金串同一装配参数（固定碎片 + 动态碎片 + 窗口）。 */
const assembler = (): ContextAssembler =>
  new ContextAssembler(['fixed-fragment'], undefined, 128_000);

test('投影跳过缺失的事件，缺少恢复裁决时不会把请求视为已批准', () => {
  const events = Array<SessionEvent>(1);
  events.push(eventOf('resume', 'turn_resumed', {}));
  const messages = assembler().build(events, []);
  assert.match(messages.at(-1)?.content ?? '', /被用户拒绝/u);
});

test('上下文统计跳过空槽，旧快照缺少的类别按零还原', () => {
  const estimator = new ContextBreakdownEstimator();
  const breakdown = estimator.estimate({ messages: Array(2), tools: [], baseFragmentCount: 0, windowTokens: 100 });
  assert.equal(breakdown.usedTokens, 0);
  const snapshot = estimator.snapshotOf(breakdown);
  assert.deepEqual(estimator.breakdownOf({ ...snapshot, tokens: {} as typeof snapshot.tokens }), breakdown);
});

test('投影逐字节一致：黄金串（HEAD 实现生成）+ 动态碎片/空串跳过', () => {
  const messages = assembler().build(sessionEvents(), ['dynamic-fragment', '']);
  assert.equal(JSON.stringify(messages), GOLDEN);
});

test('投影逐字节一致：逐步追加（缓存复用）与一次性全量重建完全相同', () => {
  const events = sessionEvents();
  const incremental = assembler();
  let last: unknown[] = [];
  for (let length = 1; length <= events.length; length += 1) {
    // 每次传**新的冻结快照数组**：前缀仍是同一批事件对象（recorder snapshot 的真实形态）。
    last = incremental.build(Object.freeze([...events.slice(0, length)]), ['dynamic-fragment']);
  }
  const oneShot = assembler().build(events, ['dynamic-fragment']);
  assert.equal(JSON.stringify(last), JSON.stringify(oneShot));
  assert.equal(JSON.stringify(last), GOLDEN);
});

test('复用路径只物化一次：上一次返回的数组不会被后续 build 追加/改写', () => {
  const events = sessionEvents();
  const incremental = assembler();
  const first = incremental.build(Object.freeze([...events.slice(0, 6)]), []);
  const snapshot = JSON.stringify(first);
  const lengthBefore = first.length;
  const next = incremental.build(Object.freeze([...events]), []);
  assert.equal(JSON.stringify(first), snapshot, '上一次返回的数组不得被复用路径原地改写');
  assert.equal(first.length, lengthBefore);
  assert.ok(next.length > first.length);
});

test('同一事件数组原地追加：无法安全复用时必须保守重建（结果仍与全量重建一致）', () => {
  const events = sessionEvents();
  const live: SessionEvent[] = [];
  const incremental = assembler();
  live.push(events[0] as SessionEvent, events[1] as SessionEvent);
  const first = incremental.build(live, []);
  const firstSnapshot = JSON.stringify(first);
  live.push(events[2] as SessionEvent, events[3] as SessionEvent);
  const grown = incremental.build(live, []);
  assert.equal(
    JSON.stringify(grown),
    JSON.stringify(assembler().build(live, [])),
    '同数组追加后必须与全量重建一致（复用与否都不能漏投影/错序）',
  );
  assert.equal(JSON.stringify(first), firstSnapshot, '上一次返回的数组不得被原地改写');
  assert.ok(grown.length > first.length);
});

test('投影缓存判否：动态碎片变化 / 前缀事件对象改写 / 同长度重建', () => {
  const events = sessionEvents();
  const incremental = assembler();
  const six = Object.freeze([...events.slice(0, 6)]) as readonly SessionEvent[];
  incremental.build(six, ['fragment-a']);
  const changedExtra = incremental.build(Object.freeze([...events]), ['fragment-b']);
  assert.equal(JSON.stringify(changedExtra), JSON.stringify(assembler().build(events, ['fragment-b'])));

  const rewritten = eventOf('e1-rewritten', 'system', { content: 'fixed-system-rewritten' });
  const drifted = [rewritten, ...events.slice(1)];
  const rebuilt = incremental.build(drifted, ['fragment-b']);
  assert.equal(
    JSON.stringify(rebuilt),
    JSON.stringify(assembler().build(drifted, ['fragment-b'])),
    '前缀事件对象改变必须整体重建',
  );

  const sameLength = incremental.build(drifted.slice(0, 2), ['fragment-b']);
  assert.equal(JSON.stringify(sameLength), JSON.stringify(assembler().build(drifted.slice(0, 2), ['fragment-b'])));
});
