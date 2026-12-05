/**
 * 属性：`TokenEstimator.reserveInput` 恒等于改造前的公式——与消息对象是否被记忆无关。
 *
 * 输入预留里的 wire 字节数按消息对象记忆（WeakMap + 浅层身份守卫），所以必须钉住：追加、
 * 原地改写、重写前缀、换 tools 之后，结果都与不带记忆的参照逐位相同。原地改写特意包含
 * 「只改一个不参与 token 记账的字段」——wire 字节数取决于全部自有字段，守卫不能只看 content。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TokenEstimator, type TokenAccountableMessage } from '../../src/kernel/context/tokenEstimator.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import { property, rng, type Random } from './harness.ts';

const estimator = new TokenEstimator();

/** 参照口径（记忆改造前的实现）：整体 JSON.stringify 后数 UTF-8 字节。 */
const referenceOf = (request: ModelRequest): number =>
  Math.max(
    estimator.estimateMessages(request.messages as readonly TokenAccountableMessage[]),
    Buffer.byteLength(JSON.stringify(request.messages), 'utf8'),
  ) + Buffer.byteLength(JSON.stringify(request.tools ?? []), 'utf8');

/** 随机消息：`content` 恒有；工具调用 / 推理文本 / 图片信封 / 旁注字段随机出现（键的书写顺序随机）。 */
const messageOf = (random: Random): Record<string, unknown> => {
  const entries: readonly (readonly [string, unknown])[] = [
    ['role', random.pick(['user', 'assistant', 'tool'])],
    ['content', random.string(60)],
    ['toolCalls', random.bool(0.5) ? Array.from({ length: random.int(1, 2) }, (_, index) => ({ id: `c${String(index)}`, name: 'nop', arguments: random.json(1) })) : undefined],
    ['reasoningContent', random.bool(0.3) ? random.string(20) : undefined],
    ['images', random.bool(0.2) ? [{ url: random.string(12), mediaType: 'image/png' }] : undefined],
    ['note', random.bool(0.4) ? random.json(1) : undefined],
  ];
  const message: Record<string, unknown> = {};
  // 两个方向各写一遍：键的书写顺序不影响字节数的记忆口径。
  const ordered = random.bool() ? entries : [...entries].reverse();
  for (const [key, value] of ordered) {
    if (value !== undefined || random.bool(0.15)) message[key] = value;
  }
  return message;
};

/** 原地改写一条消息：换 content，或只改旁注字段（不参与 token 记账，但进 wire 字节）。 */
const mutateOf = (random: Random, victim: Record<string, unknown>): void => {
  if (random.bool()) {
    victim['content'] = random.string(60);
  } else {
    victim['note'] = random.json(1);
  }
};

/** 上一试次的请求（模块级：记忆跨试次延续）。 */
let previous: ModelRequest | undefined;

/** 按随机动作从上一请求派生下一请求（追加时沿用旧消息对象——这正是记忆命中的路径）。 */
const nextRequest = (random: Random): ModelRequest => {
  const last = previous;
  const messages = [...(last?.messages ?? [])] as unknown as Record<string, unknown>[];
  let tools = last?.tools;
  const action = last === undefined
    ? 'fresh'
    : random.pick(['append', 'append', 'append', 'mutate', 'rewrite', 'retool', 'shrink', 'fresh']);
  if (action === 'fresh') {
    messages.length = 0;
    for (let index = random.int(0, 5); index > 0; index -= 1) messages.push(messageOf(random));
    tools = [];
  } else if (action === 'append') {
    for (let index = random.int(1, 3); index > 0; index -= 1) messages.push(messageOf(random));
  } else if (action === 'mutate' && messages.length > 0) {
    mutateOf(random, random.pick(messages));
  } else if (action === 'rewrite' && messages.length > 0) {
    messages[random.int(0, messages.length - 1)] = messageOf(random);
  } else if (action === 'retool') {
    tools = [{ name: 'nop', description: random.string(20), parameters: random.json(2) }];
  } else if (action === 'shrink') {
    messages.length = Math.max(0, messages.length - random.int(1, 3));
  }
  previous = { messages, tools } as unknown as ModelRequest;
  return previous;
};

test('reserveInput 恒等于改造前的公式（记忆命中 / 追加 / 原地改写 / 重写 / 换 tools / 缩短）', () => {
  property('reserveInput ≡ 旧公式', 0x3b1d, 500, (random) => {
    const request = nextRequest(random);
    assert.equal(estimator.reserveInput(request), referenceOf(request));
  });
});

test('reserveInput 对边界形状与参照一致：空消息表 / 空工具表 / 数组里的 undefined 与空洞', () => {
  const random = rng(0x51ab);
  // 数组里的 undefined 元素走不到本地 token 记账（读不到 content 即抛）；注入原生估算器后
  // 只剩 wire 字节数这一项，正好单独核对它对这些形状的口径。
  const native = new TokenEstimator();
  native.setNativeEstimator(() => 0);
  const referenceOfNative = (request: ModelRequest): number =>
    Math.max(0, Buffer.byteLength(JSON.stringify(request.messages), 'utf8'))
    + Buffer.byteLength(JSON.stringify(request.tools ?? []), 'utf8');
  const sparse: unknown[] = [messageOf(random), undefined];
  sparse.length = 4;
  const cases: readonly (readonly unknown[])[] = [[], [undefined], sparse, [messageOf(random), null]];
  for (const messages of cases) {
    for (const tools of [[], [{ name: 'nop', description: '空操作', parameters: { type: 'object' } }]]) {
      const request = { messages, tools } as unknown as ModelRequest;
      assert.equal(native.reserveInput(request), referenceOfNative(request));
      assert.equal(native.reserveInput(request), referenceOfNative(request), '同一数组再算一次不得漂移');
    }
  }
});
