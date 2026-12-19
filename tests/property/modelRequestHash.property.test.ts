/**
 * 属性：`fingerprint.of` 恒等于「整体规范序列化后取 sha256」——与有没有可复用前缀无关。
 *
 * 哈希按消息对象增量计算（公共前缀复用上一次的哈希状态），所以必须钉住：追加、原地改写、
 * 重写前缀、换 tools、缩短——任何一种变化之后，结果都与不带记忆的参照逐位相同。
 * 前缀记忆是模块级的一槽状态，试次之间自然首尾相接（上一试次的请求就是下一试次的前缀）。
 *
 * 契约边界：守卫是**浅层**的（消息对象自有字段的值不变）。更深处的原地改写不在守卫范围——
 * 消息对象按不可变使用，与 `TokenEstimator` 的记账文本记忆是同一契约。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';

import { Canonical } from '../../src/kernel/context/canonical.ts';
import { ModelRequestFingerprint } from '../../src/kernel/core/modelRequestFingerprint.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import { property, rng, type Random } from './harness.ts';

/** 单个实例贯穿全部试次：前缀记忆跨试次延续（与旧 static slots 的模块级语义一致）。 */
const fingerprint = new ModelRequestFingerprint();

/** 参照口径（增量改造前的实现）：整体规范序列化后取 sha256。 */
const referenceOf = (request: ModelRequest): string =>
  createHash('sha256')
    .update(Canonical.stableStringify({ messages: request.messages, tools: request.tools }), 'utf8')
    .digest('hex');

/** 随机消息：`role` / `content` 恒有（字符串），其余字段是否出现、是否为 undefined、嵌套值都随机。 */
const messageOf = (random: Random): Record<string, unknown> => {
  const content = random.string(40);
  const message: Record<string, unknown> = random.bool()
    ? { content, role: 'user' }
    : { role: random.pick(['user', 'assistant', 'tool']), content };
  for (const key of ['toolCalls', 'reasoningContent', 'images', 'note']) {
    if (!random.bool(0.4)) continue;
    message[key] = random.bool(0.15) ? undefined : random.json(2);
  }
  return message;
};

/** 随机工具表（键的书写顺序随机；可为空）。 */
const toolsOf = (random: Random): Record<string, unknown>[] =>
  Array.from({ length: random.int(0, 3) }, (_, index) => {
    const name = `tool_${String(index)}`;
    return random.bool()
      ? { name, description: random.string(30), parameters: random.json(2) }
      : { parameters: random.json(2), description: random.string(30), name };
  });

/** 原地改写一条消息（浅层：增字段 / 换 content / 删字段）——守卫必须判否。 */
const mutateOf = (random: Random, victim: Record<string, unknown>): void => {
  const kind = random.int(0, 2);
  if (kind === 0) {
    victim[random.pick(['note', 'extra'])] = random.json(1);
  } else if (kind === 1) {
    victim['content'] = random.string(40);
  } else {
    delete victim[random.pick(['toolCalls', 'reasoningContent', 'images', 'note', 'missing'])];
  }
};

/** 上一试次的请求（模块级：前缀记忆跨试次延续）。 */
let previous: ModelRequest | undefined;

/** 按随机动作从上一请求派生下一请求（追加时沿用旧消息对象——这正是前缀复用的路径）。 */
const nextRequest = (random: Random): ModelRequest => {
  const last = previous;
  const messages = [...(last?.messages ?? [])] as unknown as Record<string, unknown>[];
  let tools: readonly unknown[] | undefined = last?.tools;
  const action = last === undefined
    ? 'fresh'
    : random.pick(['append', 'append', 'append', 'mutate', 'rewrite', 'retool', 'shrink', 'fresh']);
  if (action === 'fresh') {
    messages.length = 0;
    for (let index = random.int(0, 5); index > 0; index -= 1) messages.push(messageOf(random));
    tools = toolsOf(random);
  } else if (action === 'append') {
    for (let index = random.int(1, 3); index > 0; index -= 1) messages.push(messageOf(random));
  } else if (action === 'mutate' && messages.length > 0) {
    mutateOf(random, random.pick(messages));
  } else if (action === 'rewrite' && messages.length > 0) {
    messages[random.int(0, messages.length - 1)] = messageOf(random);
  } else if (action === 'retool') {
    tools = toolsOf(random);
  } else if (action === 'shrink') {
    messages.length = Math.max(0, messages.length - random.int(1, 3));
  }
  previous = { messages, tools } as unknown as ModelRequest;
  return previous;
};

test('fingerprint.of 恒等于整体规范序列化的 sha256（前缀复用 / 追加 / 原地改写 / 重写 / 换 tools / 缩短）', () => {
  property('request hash ≡ sha256(canonical)', 0x7a5c, 500, (random) => {
    const request = nextRequest(random);
    assert.equal(fingerprint.of(request), referenceOf(request));
  });
});

test('fingerprint.of 对边界元素与参照一致：空表 / undefined / 函数 / 稀疏空洞 / Date / NaN / tools 缺省', () => {
  const random = rng(0x1e9e);
  const sparse: unknown[] = [messageOf(random), undefined];
  sparse.length = 4;
  const cases: readonly (readonly unknown[])[] = [
    [],
    [undefined],
    [() => 1],
    sparse,
    [new Date(0), messageOf(random)],
    [{ role: 'user', content: 'x', extra: Number.NaN }],
  ];
  for (const messages of cases) {
    for (const tools of [[], toolsOf(random)]) {
      const request = { messages, tools } as unknown as ModelRequest;
      assert.equal(fingerprint.of(request), referenceOf(request));
      // 同一数组再哈希一次：走的是前缀命中的路径，结果不得漂移。
      assert.equal(fingerprint.of(request), referenceOf(request));
    }
  }
  // 越出契约的输入（tools 缺省）：整体走规范序列化，与参照一致。
  const noTools = { messages: [messageOf(random)] } as unknown as ModelRequest;
  assert.equal(fingerprint.of(noTools), referenceOf(noTools));
});
