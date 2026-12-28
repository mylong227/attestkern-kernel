/**
 * 覆盖补测：`adapters/live/consoleLiveView.ts`（控制台实时视图）。
 *
 * 输出端用假 Writable（可注入 `isTTY`），不写真实 stderr/stdout。
 */
import assert from 'node:assert/strict';
import type { Writable } from 'node:stream';
import { test } from 'vitest';

import { ConsoleLiveView } from '../../../../src/kernel/adapters/live/consoleLiveView.ts';

class FakeOut {
  public readonly chunks: string[] = [];
  public isTTY: boolean;

  public constructor(isTTY: boolean) {
    this.isTTY = isTTY;
  }

  public write(chunk: string): boolean {
    this.chunks.push(String(chunk));
    return true;
  }

  public text(): string {
    return this.chunks.join('');
  }
}

const asWritable = (out: FakeOut): Writable => out as unknown as Writable;

test('非 TTY：静默（不写控制码、不建状态）', () => {
  const out = new FakeOut(false);
  const view = new ConsoleLiveView(asWritable(out));
  view.onToolInput({ id: 'c1', name: 'shell', partialJson: '{"x":1}' });
  assert.equal(out.chunks.length, 0);
});

test('TTY：清行 + 参数预览；同一调用增量刷新同一状态', () => {
  const out = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out));
  view.onToolInput({ sessionId: 's1', id: 'c1', name: 'shell', partialJson: '{"comm' });
  assert.equal(out.chunks.length, 1);
  assert.match(out.text(), /\x1b\[2K\r/);
  assert.match(out.text(), /调用 shell/);
  assert.match(out.text(), /\{"comm/);

  view.onToolInput({ sessionId: 's1', id: 'c1', partialJson: '{"command":"ls"}' });
  assert.match(out.chunks.at(-1) ?? '', /调用 shell.*\{"command":"ls"\}/u);
  assert.equal(out.chunks.length, 2);
});

test('缺 sessionId / id / name 时的键与展示名回落 default / tool', () => {
  const out = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out));
  view.onToolInput({ partialJson: '{}' });
  assert.match(out.text(), /调用 tool/);

  view.onToolInput({ id: 'c2', partialJson: '{"a":1}' });
  assert.match(out.chunks.at(-1) ?? '', /调用 tool.*\{"a":1\}/u);

  // 后续增量补上 name：展示名从 tool 更新为真实名。
  view.onToolInput({ id: 'c3', name: 'read_file', partialJson: '{}' });
  assert.match(out.text(), /调用 read_file/);
});

test('状态表上限 64：超限淘汰最旧条目（不无限增长）', () => {
  const out = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out));
  for (let index = 0; index < 70; index += 1) {
    view.onToolInput({ sessionId: 's', id: `c${String(index)}`, name: 'shell', partialJson: '{}' });
  }
  for (const id of ['c6', 'c69', 'c5', 'c0']) {
    view.onToolInput({ sessionId: 's', id, partialJson: '{}' });
    const expected = id === 'c6' || id === 'c69' ? /调用 shell/u : /调用 tool/u;
    assert.match(out.chunks.at(-1) ?? '', expected, id);
  }
});

test('CJK 预览按 2 列宽截断到 64 列并加省略号', () => {
  const out = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out));
  const wide = '汉'.repeat(40);
  view.onToolInput({ id: 'cjk', name: 'shell', partialJson: wide });
  assert.match(out.text(), new RegExp(`${'汉'.repeat(32)}…`));
});

test('预览恰好填满 64 列不加省略号，剩一列时不能显示半个汉字', () => {
  const out = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out));
  const full = 'a'.repeat(62) + '汉';
  view.onToolInput({ partialJson: full });
  assert.ok(out.text().includes(full));
  assert.doesNotMatch(out.text(), /…/u);
  const prefix = 'a'.repeat(63);
  view.onToolInput({ partialJson: prefix + '汉' });
  assert.ok(out.text().includes(prefix + '…'));
});

test('onTextDelta：仅注入文本通道时写；未注入静默', () => {
  const out = new FakeOut(true);
  const text = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out), asWritable(text));
  view.onTextDelta('第一段');
  view.onTextDelta('第二段');
  assert.equal(text.text(), '第一段第二段');
  assert.equal(out.chunks.length, 0);

  const silent = new FakeOut(true);
  const noText = new ConsoleLiveView(asWritable(silent));
  noText.onTextDelta('丢弃');
  assert.equal(silent.chunks.length, 0);
});

test('onStreamReset：清掉该会话全部状态；有文本通道时额外提示重试', () => {
  const out = new FakeOut(true);
  const text = new FakeOut(true);
  const view = new ConsoleLiveView(asWritable(out), asWritable(text));
  view.onToolInput({ sessionId: 's1', id: 'a', name: 'shell', partialJson: '{}' });
  view.onToolInput({ sessionId: 's1', id: 'b', name: 'shell', partialJson: '{}' });
  view.onToolInput({ sessionId: 's2', id: 'c', name: 'shell', partialJson: '{}' });
  const before = out.chunks.length;

  view.onStreamReset('s1', 2);
  assert.equal(out.chunks.length, before + 1);
  assert.match(out.text(), /模型重试 2/);
  for (const id of ['a', 'b']) {
    view.onToolInput({ sessionId: 's1', id, partialJson: '{}' });
    assert.match(out.chunks.at(-1) ?? '', /调用 tool/u);
  }
  view.onToolInput({ sessionId: 's2', id: 'c', partialJson: '{}' });
  assert.match(out.chunks.at(-1) ?? '', /调用 shell/u);

  // 无文本通道：只清状态，不写重试提示。
  const quiet = new FakeOut(true);
  const noText = new ConsoleLiveView(asWritable(quiet));
  noText.onToolInput({ sessionId: 's1', id: 'a', name: 'shell', partialJson: '{}' });
  const count = quiet.chunks.length;
  noText.onStreamReset('s1', 1);
  assert.equal(quiet.chunks.length, count);
  noText.onToolInput({ sessionId: 's1', id: 'a', partialJson: '{}' });
  assert.match(quiet.chunks.at(-1) ?? '', /调用 tool/u);
});
