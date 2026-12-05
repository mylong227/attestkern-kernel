/**
 * 确定性工作量判据（不测墙钟）：`reserveInput` 里的 wire 字节数按消息对象记忆。
 *
 * 口径：消息带 `toJSON`，`JSON.stringify` 每碰它一次记一次。同一批对象第二次计算不再序列化；
 * 追加只有新增消息付一次；改任何自有字段（不只是 content）只有那一条重算——每次都与改造前的
 * 公式逐位相同。回归形态：每次 `reserveInput` 都把全部消息重新序列化。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TokenEstimator, type TokenAccountableMessage } from '../../src/kernel/context/tokenEstimator.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';

/** `JSON.stringify` 碰到 {@link CountedMessage} 的累计次数（模块级：计数若是消息的自有字段，会被守卫当成改写）。 */
let stringifyCalls = 0;

/** 带 `toJSON` 的消息：被序列化一次记一次。 */
class CountedMessage {
  public readonly role = 'user';
  public constructor(public readonly content: string) {}
  public toJSON(): { readonly role: string; readonly content: string } {
    stringifyCalls += 1;
    return { role: this.role, content: this.content };
  }
}

/** 参照口径（记忆改造前的实现）：整体 JSON.stringify 后数 UTF-8 字节。它自己也会触发计数，所以总在计数之后才算。 */
const referenceOf = (estimator: TokenEstimator, request: ModelRequest): number =>
  Math.max(
    estimator.estimateMessages(request.messages as readonly TokenAccountableMessage[]),
    Buffer.byteLength(JSON.stringify(request.messages), 'utf8'),
  ) + Buffer.byteLength(JSON.stringify(request.tools ?? []), 'utf8');

/** 算一次 `reserveInput`：返回结果，以及这一次计算里 `JSON.stringify` 碰到消息的次数。 */
const measure = (estimator: TokenEstimator, request: ModelRequest): { readonly reserve: number; readonly stringified: number } => {
  stringifyCalls = 0;
  const reserve = estimator.reserveInput(request);
  return { reserve, stringified: stringifyCalls };
};

test('reserveInput 按消息对象记忆 wire 字节数：同对象不再序列化，追加只算新增，改写只算那一条', () => {
  const estimator = new TokenEstimator();
  const first = Array.from({ length: 20 }, (_, index) => new CountedMessage(`消息 ${String(index)}`));
  const base = { messages: first, tools: [] } as unknown as ModelRequest;

  const initial = measure(estimator, base);
  assert.equal(initial.reserve, referenceOf(estimator, base));
  assert.equal(initial.stringified, 20, '首次：每条消息各序列化一次');

  const again = measure(estimator, base);
  assert.equal(again.reserve, initial.reserve);
  assert.equal(again.stringified, 0, '同一批对象：不再序列化');

  const extended = { messages: [...first, new CountedMessage('新增')], tools: [] } as unknown as ModelRequest;
  const appended = measure(estimator, extended);
  assert.equal(appended.reserve, referenceOf(estimator, extended));
  assert.equal(appended.stringified, 1, '追加：只有新增消息付一次');

  // 只改一条消息的 content ⇒ 守卫判否，只有它重算。
  (first[3] as unknown as { content: string }).content = '改写';
  const rewritten = measure(estimator, extended);
  assert.equal(rewritten.reserve, referenceOf(estimator, extended));
  assert.equal(rewritten.stringified, 1, '被改写的那一条重算，其余仍命中');

  // 换 tools：消息全部命中，只有工具表重新序列化。
  const retooled = measure(estimator, { ...extended, tools: [{ name: 'nop', description: '空操作', parameters: { type: 'object' } }] } as unknown as ModelRequest);
  assert.equal(retooled.stringified, 0, 'tools 变化与消息的记忆无关');
});
