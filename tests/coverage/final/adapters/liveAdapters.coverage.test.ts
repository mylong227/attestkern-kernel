/**
 * final 收口 · `src/kernel/adapters/live/**`：组合实时视图的增删去重、增量转发与可选能力分支。
 *
 * 全部使用本地记录桩，不触真实流。
 */
import assert from 'node:assert/strict';
import type { Writable } from 'node:stream';
import { test } from 'vitest';

import { CompositeLiveView } from '../../../../src/kernel/adapters/live/compositeLiveView.ts';
import { ConsoleLiveView } from '../../../../src/kernel/adapters/live/consoleLiveView.ts';
import type { ToolInputDelta } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolInputSink } from '../../../../src/contracts/ports/tool/toolInputSink.ts';

const delta: ToolInputDelta = { sessionId: 'sess-1', id: 'call-1', name: 'read', partialJson: '{"p"' };

/** 记录全部回调的实时视图桩；可选能力通过构造开关控制。 */
class SinkStub implements ToolInputSink {
  public readonly name: string;
  public readonly inputs: ToolInputDelta[] = [];
  public readonly resets: { sessionId: string; attempt: number }[] = [];
  public readonly texts: { text: string; sessionId: string | undefined }[] = [];
  public readonly withReset: boolean;
  public readonly withText: boolean;

  public constructor(name: string, withReset = true, withText = true) {
    this.name = name;
    this.withReset = withReset;
    this.withText = withText;
    if (withReset) {
      this.onStreamReset = (sessionId: string, attempt: number): void => {
        this.resets.push({ sessionId, attempt });
      };
    }
    if (withText) {
      this.onTextDelta = (text: string, sessionId?: string): void => {
        this.texts.push({ text, sessionId });
      };
    }
  }

  public onToolInput(input: ToolInputDelta): void {
    this.inputs.push(input);
  }

  public readonly onStreamReset?: (sessionId: string, attempt: number) => void;
  public readonly onTextDelta?: (text: string, sessionId?: string) => void;
}

test('CompositeLiveView：构造注入 + 去重追加 + 移除（不存在时静默）', () => {
  const first = new SinkStub('first');
  const view = new CompositeLiveView([first]);
  assert.equal(view.name, 'composite-live-view');

  view.addSink(first);
  view.addSink(new SinkStub('second'));
  view.removeSink(new SinkStub('missing'));
  view.removeSink(first);

  view.onToolInput(delta);
  assert.deepEqual(first.inputs, [], '已移除的 sink 不再收到增量');
});

test('CompositeLiveView：增量按序广播给全部 sink', () => {
  const first = new SinkStub('first');
  const second = new SinkStub('second');
  const view = new CompositeLiveView([first, second]);
  view.onToolInput(delta);
  assert.deepEqual(first.inputs, [delta]);
  assert.deepEqual(second.inputs, [delta]);
});

test('CompositeLiveView：流重置只转发给声明该能力的 sink', () => {
  const capable = new SinkStub('capable', true);
  const plain = new SinkStub('plain', false);
  const view = new CompositeLiveView([capable, plain]);
  view.onStreamReset('sess-1', 3);
  assert.deepEqual(capable.resets, [{ sessionId: 'sess-1', attempt: 3 }]);
  assert.deepEqual(plain.resets, []);
});

test('CompositeLiveView：文本增量单参/双参两种口径 + 跳过未声明能力的 sink', () => {
  const capable = new SinkStub('capable', true, true);
  const plain = new SinkStub('plain', true, false);
  const view = new CompositeLiveView([capable, plain]);

  view.onTextDelta('no-session');
  view.onTextDelta('with-session', 'sess-9');
  assert.deepEqual(capable.texts, [
    { text: 'no-session', sessionId: undefined },
    { text: 'with-session', sessionId: 'sess-9' },
  ]);
  assert.deepEqual(plain.texts, []);
});

/** 可写出口桩：记录写入片段，并按需声明 TTY。 */
class OutStub {
  public readonly chunks: string[] = [];
  public readonly isTTY: boolean | undefined;

  public constructor(isTTY?: boolean) {
    this.isTTY = isTTY;
  }

  public write(chunk: string): boolean {
    this.chunks.push(chunk);
    return true;
  }

  public asWritable(): Writable {
    return this as unknown as Writable;
  }
}

const CLEAR_LINE = '\x1b[2K\r';

/** 渲染行与 `renderToolInputProgress` 同口径（包含 ANSI 着色）。 */
const rendered = (name: string, preview: string): string =>
  `\x1b[36m\x1b[1m⚙\x1b[0m \x1b[36m调用 ${name}\x1b[0m \x1b[2m参数: ${preview}\x1b[0m`;

test('ConsoleLiveView：非 TTY 静默，不产生控制码', () => {
  const out = new OutStub(false);
  const view = new ConsoleLiveView(out.asWritable());
  view.onToolInput(delta);
  assert.deepEqual(out.chunks, []);
});

test('ConsoleLiveView：TTY 下原地刷新，名称/参数缺省走兜底', () => {
  const out = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable());
  assert.equal(view.name, 'console-live-view');
  view.onToolInput(delta);
  assert.equal(out.chunks[0], `${CLEAR_LINE}${rendered('read', '{"p"')}`);
  // 同一 key 的后续增量覆盖累积片段；无 sessionId/id/name 的增量走 default 键与 'tool' 名。
  view.onToolInput({ sessionId: 'sess-1', id: 'call-1', partialJson: '{"p":"x"}' });
  assert.equal(out.chunks[1], `${CLEAR_LINE}${rendered('read', '{"p":"x"}')}`);
  view.onToolInput({ partialJson: '{}' });
  assert.equal(out.chunks[2], `${CLEAR_LINE}${rendered('tool', '{}')}`);
});

test('ConsoleLiveView：CJK 双宽截断到 64 列后加省略号', () => {
  const out = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable());
  const long = '中'.repeat(40);
  view.onToolInput({ partialJson: long });
  assert.equal(out.chunks[0], `${CLEAR_LINE}${rendered('tool', `${'中'.repeat(32)}…`)}`);
});

test('ConsoleLiveView：状态表有界（>64 个调用 id 触发淘汰）', () => {
  const out = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable());
  for (let i = 0; i < 80; i += 1) {
    view.onToolInput({ id: `call-${String(i)}`, partialJson: '{}' });
  }
  assert.equal(out.chunks.length, 80);
});

test('ConsoleLiveView：流重置按会话清理状态并在声明文本通道时提示', () => {
  const out = new OutStub(true);
  const textOut = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable(), textOut.asWritable());
  view.onToolInput({ sessionId: 's1', id: 'a', partialJson: '{"a":' });
  view.onToolInput({ sessionId: 's2', id: 'b', partialJson: '{"b":' });
  view.onStreamReset('s1', 2);
  assert.equal(out.chunks.at(-1), '\n[模型重试 2：前一次流式输出作废]\n');
  // s1 的状态已清空：下一个增量从空累积片段重新开始（而不是旧片段）。
  view.onToolInput({ sessionId: 's1', id: 'a', partialJson: '{"c":' });
  assert.equal(out.chunks.at(-1), `${CLEAR_LINE}${rendered('tool', '{"c":')}`);
  // s2 不受影响：同名同 key 更新仍是覆盖语义。
  view.onToolInput({ sessionId: 's2', id: 'b', name: 'grep', partialJson: '{"b":2}' });
  assert.equal(out.chunks.at(-1), `${CLEAR_LINE}${rendered('grep', '{"b":2}')}`);
});

test('ConsoleLiveView：未注入文本通道时文本增量与重置提示都不写', () => {
  const out = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable());
  view.onTextDelta('invisible');
  view.onStreamReset('s1', 1);
  assert.deepEqual(out.chunks, []);
});

test('ConsoleLiveView：注入文本通道时文本增量直接写入', () => {
  const out = new OutStub(true);
  const textOut = new OutStub(true);
  const view = new ConsoleLiveView(out.asWritable(), textOut.asWritable());
  view.onTextDelta('hello');
  assert.deepEqual(textOut.chunks, ['hello']);
  assert.deepEqual(out.chunks, []);
});
