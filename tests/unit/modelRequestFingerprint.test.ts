/**
 * 阶段 2 步骤 3：请求指纹实例化的状态归属契约。
 *
 * 旧 `ModelRequestHash` 用进程级 `static slots` 按首条消息对象分槽，跨会话共享、测试靠全局
 * reset 隔离。新 `ModelRequestFingerprint` 把缓存持有者改成实例（由 `SessionScopedState`
 * 按会话持有）。本文件钉住两条判据：
 *  1. 两个独立实例各自维护前缀缓存，互不命中对方的槽（并行 Session/Runtime 隔离）；
 *  2. 哈希工厂在构造处注入，而非静态覆写——fake 工厂被真实调用，且不改变输出正确性语义。
 * 逐字节等价的 characterization 由 modelRequestHashWork / Replay / property 三份既有测试承担。
 */
import assert from 'node:assert/strict';
import { createHash, type Hash } from 'node:crypto';
import { test } from 'vitest';

import { ModelRequestFingerprint } from '../../src/kernel/core/modelRequestFingerprint.ts';
import { Canonical } from '../../src/kernel/context/canonical.ts';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';

const messagesOf = (count: number, prefix: string): ModelRequest['messages'] =>
  Array.from({ length: count }, (_, index) => ({ role: 'user' as const, content: `${prefix}${String(index)}` }));

/** 参照口径：整体规范序列化后 sha256（与增量路径逐字节一致）。 */
const referenceOf = (request: ModelRequest): string =>
  createHash('sha256').update(Canonical.stableStringify({ messages: request.messages, tools: request.tools }), 'utf8').digest('hex');

test('两个独立实例各自持有前缀缓存：A 的槽不会被 B 命中，输出仍逐字节一致', () => {
  const a = new ModelRequestFingerprint();
  const b = new ModelRequestFingerprint();
  const prefix = messagesOf(10, '共享前缀-');
  const aRequest = { messages: prefix, tools: [] };
  const bRequest = { messages: prefix, tools: [] };

  // A 先记下这条前缀；B 从未见过同一首条消息对象。
  assert.equal(a.of(aRequest), referenceOf(aRequest));
  assert.equal(b.of(bRequest), referenceOf(bRequest), 'B 无缓存路径输出与参照一致');

  // A 追加一条（命中自己的槽）；B 同样追加，但 B 的槽里是 B 自己的前缀快照。
  const aNext = { messages: [...prefix, { role: 'user' as const, content: 'A 新增' }], tools: [] };
  const bNext = { messages: [...prefix, { role: 'user' as const, content: 'B 新增' }], tools: [] };
  assert.equal(a.of(aNext), referenceOf(aNext), 'A 命中自身槽后仍逐字节一致');
  assert.equal(b.of(bNext), referenceOf(bNext), 'B 独立实例同样正确');
  assert.notEqual(a.of(aNext), b.of(bNext), '两实例状态独立，不共享前缀字节');

  // 原地改写前缀后：两实例都判否并整份重算，结果仍与参照一致。
  const mutated = [...prefix, { role: 'user' as const, content: 'A 新增' }];
  (mutated[2] as { content: string }).content = '被改写';
  const mutatedRequest = { messages: mutated, tools: [] };
  assert.equal(a.of(mutatedRequest), referenceOf(mutatedRequest), 'A 守卫判否后整份重算');
  assert.equal(b.of(mutatedRequest), referenceOf(mutatedRequest), 'B 守卫判否后整份重算');
});

test('哈希工厂在构造处注入：fake 工厂被真实调用，且不靠静态覆写', () => {
  let calls = 0;
  const fakeFactory = (algorithm: string): Hash => {
    calls += 1;
    assert.equal(algorithm, 'sha256', '工厂收到固定算法名');
    return createHash(algorithm);
  };
  const fingerprint = new ModelRequestFingerprint(fakeFactory);
  const request = { messages: messagesOf(3, '注入-'), tools: [] };
  assert.equal(fingerprint.of(request), referenceOf(request), '注入真实工厂后输出与参照一致');
  assert.ok(calls > 0, 'fake 工厂被真实调用（构造注入而非静态路径）');
  const before = calls;
  fingerprint.canonicalOf(request);
  fingerprint.same(request, request);
  assert.equal(calls, before, '纯字节串比对不走哈希工厂');
});
