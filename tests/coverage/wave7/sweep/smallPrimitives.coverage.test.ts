/**
 * wave7 清扫 · 内核小原语一批（均无外部 IO，全部注入桩）：
 *
 * - `ServiceKey`：令牌字符串化（日志/错误消息里直接引用）；
 * - `SessionRunTable`：在跑会话表的条件移除与快照（防止先结束的回合清掉后启动的会话）；
 * - `ConsoleEventPort`：事件单行落 stderr（与 stdout 结构化输出分流）；
 * - `DefaultUserResponder`：无人值守占位回答（ask 与同步 answersFor 同一口径）；
 * - `CompositeLiveView`：多端实时视图的增删去重、增量广播与能力可选转发；
 * - `RepoMapMemo`：单槽位 memo 的命中/失效/计数与命中率上报。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CompositeLiveView } from '../../../../src/kernel/adapters/live/compositeLiveView.ts';
import { ConsoleEventPort } from '../../../../src/kernel/adapters/event/consoleEventPort.ts';
import { DefaultUserResponder } from '../../../../src/kernel/adapters/user/defaultUserResponder.ts';
import { RepoMapMemo } from '../../../../src/kernel/context/repoMap/repoMapMemo.ts';
import { ServiceKey } from '../../../../src/contracts/ports/composition/serviceKey.ts';
import { SessionRunTable } from '../../../../src/kernel/core/sessionRunTable.ts';
import type { SessionRunEntry } from '../../../../src/kernel/core/sessionRunTable.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AskQuestion } from '../../../../src/contracts/ports/runtime/userResponder/askQuestion.ts';
import type { ToolInputDelta } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolInputSink } from '../../../../src/contracts/ports/tool/toolInputSink.ts';

/** 记录型实时视图实现（带全部可选能力）。 */
class RecordingSink implements ToolInputSink {
  public readonly name = 'recording';
  public readonly inputs: ToolInputDelta[] = [];
  public readonly texts: string[] = [];
  public readonly resets: string[] = [];

  public onToolInput(delta: ToolInputDelta): void {
    this.inputs.push(delta);
  }

  public onTextDelta(text: string, sessionId?: string): void {
    this.texts.push(sessionId === undefined ? text : `${sessionId}|${text}`);
  }

  public onStreamReset(sessionId: string, attempt: number): void {
    this.resets.push(`${sessionId}@${String(attempt)}`);
  }
}

/** 只声明必需能力的旧式实时视图（可选能力缺省）。 */
class MinimalSink implements ToolInputSink {
  public readonly name = 'minimal';
  public readonly inputs: ToolInputDelta[] = [];

  public onToolInput(delta: ToolInputDelta): void {
    this.inputs.push(delta);
  }
}

/** 造一个最小会话事件（控制台端口只需可 JSON 序列化）。 */
const eventOf = (): SessionEvent => ({
  id: 'e-1',
  type: 'tool_call',
  sessionId: 'sess-1',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq: 1,
  payload: { callId: 'c1', name: 'read_file' },
});

/** 造一个最小登记项（口径只需引用相等）。 */
const entryOf = (tag: string): SessionRunEntry =>
  ({ tag, cancel: {}, persister: {}, rewinder: async () => undefined, events: () => [] }) as unknown as SessionRunEntry;

test('ServiceKey：name 字段即容器键，toString 直接给出键名', () => {
  const key = new ServiceKey<number>('port.counter');
  assert.equal(key.name, 'port.counter');
  assert.equal(key.toString(), 'port.counter');
  assert.equal(`${key}`, 'port.counter');
});

test('SessionRunTable：登记/查询/条件移除/快照全部按插入序', () => {
  const table = new SessionRunTable();
  const first = entryOf('first');
  const second = entryOf('second');
  assert.equal(table.has('s1'), false);
  assert.equal(table.get('s1'), undefined);

  table.set('s1', first);
  table.set('s2', second);
  assert.equal(table.has('s1'), true);
  assert.equal(table.get('s2'), second);
  assert.deepEqual(table.ids(), ['s1', 's2']);
  assert.deepEqual(table.all(), [first, second]);

  assert.equal(table.deleteIf('s1', second), false, '登记项不符时不误删');
  assert.equal(table.has('s1'), true);
  assert.equal(table.deleteIf('s1', first), true);
  assert.equal(table.has('s1'), false);

  table.set('s3', first);
  table.delete('s3');
  assert.equal(table.has('s3'), false);
  assert.deepEqual(table.ids(), ['s2'], '删除后只余未删项');
});

test('ConsoleEventPort：单行 JSON 落 stderr，不混入 stdout', () => {
  const chunks: string[] = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    const port = new ConsoleEventPort();
    assert.equal(port.name, 'console');
    port.emit(eventOf());
  } finally {
    process.stderr.write = original;
  }
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0]?.endsWith('\n'));
  const parsed = JSON.parse(String(chunks[0])) as SessionEvent;
  assert.equal(parsed.id, 'e-1');
  assert.equal(parsed.type, 'tool_call');
});

test('DefaultUserResponder：无人值守占位回答 ask 与同步 answersFor 同一口径', async () => {
  const responder = new DefaultUserResponder();
  assert.equal(responder.name, 'default');
  const questions: AskQuestion[] = [
    { id: 'q1', question: '选一个', options: [{ label: 'a' }] },
    { id: 'q2', question: '再选一个', multiSelect: true },
  ];
  const answers = await responder.ask(questions);
  assert.deepEqual(
    answers.map((answer) => answer.id),
    ['q1', 'q2'],
  );
  for (const answer of answers) {
    assert.deepEqual(answer.selected, []);
    assert.match(answer.custom ?? '', /未配置交互式用户回答/u);
  }
  assert.deepEqual(DefaultUserResponder.answersFor([]), []);
  const single: AskQuestion[] = [{ id: 'q9', question: '单独问' }];
  assert.deepEqual(
    DefaultUserResponder.answersFor(single).map((answer) => answer.id),
    ['q9'],
  );
});

test('CompositeLiveView：增删去重、广播与可选能力转发（含 sessionId 两种形态）', () => {
  const full = new RecordingSink();
  const minimal = new MinimalSink();
  const view = new CompositeLiveView([full]);
  assert.equal(view.name, 'composite-live-view');

  view.addSink(full);
  view.addSink(minimal);

  const delta: ToolInputDelta = { partialJson: '{"text":"h' };
  view.onToolInput(delta);
  assert.deepEqual(full.inputs, [delta]);
  assert.deepEqual(minimal.inputs, [delta]);

  view.onStreamReset('sess-1', 2);
  assert.deepEqual(full.resets, ['sess-1@2'], '无该能力的子视图被跳过');

  view.onTextDelta('hi');
  view.onTextDelta('there', 'sess-1');
  assert.deepEqual(full.texts, ['hi', 'sess-1|there']);
  assert.equal(minimal.inputs.length, 1, '文本增量不混入工具输入');

  view.removeSink(minimal);
  view.removeSink(minimal);
  view.onToolInput(delta);
  assert.equal(minimal.inputs.length, 1, '移除后不再收到增量（重复移除静默）');
  assert.deepEqual(full.inputs, [delta, delta], '重复追加只转发一次');
});

test('RepoMapMemo：键与语料实例双匹配才命中，失效/覆盖/计数与上报一致', () => {
  const samples: boolean[] = [];
  const memo = new RepoMapMemo((hit) => samples.push(hit));
  const corpus = { root: '/repo' };
  const other = { root: '/repo' };

  assert.deepEqual(memo.lookup('k', corpus), { hit: false, text: null });
  memo.store('k', corpus, 'text');
  assert.deepEqual(memo.lookup('k', corpus), { hit: true, text: 'text' });
  assert.deepEqual(memo.lookup('k2', corpus), { hit: false, text: null }, '键不同即未命中');
  assert.deepEqual(memo.lookup('k', other), { hit: false, text: null }, '语料实例换了即未命中');
  assert.deepEqual(samples, [false, true, false, false]);

  memo.store('k', corpus, null);
  assert.deepEqual(memo.lookup('k', corpus), { hit: true, text: null }, 'null 文本也是有效命中');
  assert.deepEqual(memo.stats(), { hits: 2, misses: 3, filled: true });

  memo.invalidate();
  assert.deepEqual(memo.stats(), { hits: 2, misses: 3, filled: false });
  assert.equal(new RepoMapMemo().lookup('k', corpus).hit, false, '缺省上报回调时不统计且行为不变');
});
