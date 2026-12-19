/**
 * 确定性工作量判据（不测墙钟）：请求哈希按消息对象增量计算。
 *
 * 口径：数 `Canonical.canonicalize` 落在「被观察的消息对象」上的次数。相邻请求共享稳定前缀时，
 * 旧消息 0 次、末条与新增消息各 1 次；守卫判否（原地改写）时整份重算，结果仍与参照一致。
 * 回归形态：每一步都对全部消息重新规范化。另钉住「动态 system 尾段每步重建仍命中稳定前缀」——
 * 旧实现把末条留在前缀状态里，真实回合带 repo-map 尾段时每步都会失配。
 * 末尾在真实回合里复核同一事实：相邻两步发给模型的请求共享消息对象，增量路径确实命中。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
  type ModelRequest,
  type ToolPort,
} from '../../src/index.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Canonical } from '../../src/kernel/context/canonical.ts';
import { ModelRequestFingerprint } from '../../src/kernel/core/modelRequestFingerprint.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';

/** 单个实例贯穿本文件全部用例：前缀记忆跨用例延续（与旧 static slots 语义一致）。 */
const fingerprint = new ModelRequestFingerprint();
/** 数 `Canonical.canonicalize` 落在被观察对象上的次数（用完必须 `restore()`）。 */
class CanonicalCounter {
  private calls = 0;
  private readonly watched = new WeakSet<object>();
  private readonly original = Canonical.canonicalize;

  public constructor() {
    Canonical.canonicalize = (value: unknown): unknown => {
      if (typeof value === 'object' && value !== null && this.watched.has(value)) this.calls += 1;
      return this.original(value);
    };
  }

  /** 开始观察这批对象。 */
  public watch(targets: readonly unknown[]): void {
    for (const target of targets) {
      if (typeof target === 'object' && target !== null) this.watched.add(target);
    }
  }

  /** 取走自上次以来的次数并清零。 */
  public take(): number {
    const calls = this.calls;
    this.calls = 0;
    return calls;
  }

  /** 还原 `Canonical.canonicalize`。 */
  public restore(): void {
    Canonical.canonicalize = this.original;
  }
}

/** 参照口径（增量改造前的实现）：整体规范序列化后取 sha256。 */
const referenceOf = (request: ModelRequest): string =>
  createHash('sha256')
    .update(Canonical.stableStringify({ messages: request.messages, tools: request.tools }), 'utf8')
    .digest('hex');

const messagesOf = (count: number, prefix: string): ModelMessage[] =>
  Array.from({ length: count }, (_, index) => ({ role: 'user', content: `${prefix}${String(index)}` }));

test('请求哈希按前缀增量：共享前缀时只规范化新增消息；原地改写后整份重算且结果仍正确', () => {
  const first = messagesOf(50, '旧');
  const added = messagesOf(2, '新');
  const counter = new CanonicalCounter();
  try {
    counter.watch([...first, ...added]);
    fingerprint.of({ messages: first, tools: [] });
    assert.equal(counter.take(), 50, '首次哈希：每条消息各规范化一次');

    fingerprint.of({ messages: [...first, ...added], tools: [] });
    assert.equal(counter.take(), 3, '前缀命中：旧消息 0 次；上一步末条（可能被重建）与新增消息各 1 次');

    fingerprint.of({ messages: [...first, ...added], tools: [{ name: 'nop', description: '空操作', parameters: { type: 'object' } }] });
    assert.equal(counter.take(), 1, '只换 tools：消息只重算末条，稳定前缀 0 次');

    // 原地改写第 10 条消息：守卫必须判否，否则哈希停留在改写前的值。
    const mutated = [...first, ...added];
    (mutated[9] as unknown as { content: string }).content = '原地改写';
    const request = { messages: mutated, tools: [] };
    const hashed = fingerprint.of(request);
    assert.equal(counter.take(), 52, '守卫判否 ⇒ 整份重算');
    assert.equal(hashed, referenceOf(request), '重算的结果与参照一致');
    counter.take(); // 参照公式自己的规范化不计入下面的工作量。
    fingerprint.of(request);
    assert.equal(counter.take(), 1, '紧随其后同一请求：稳定前缀命中，只有末条进摘要');
  } finally {
    counter.restore();
  }
});

test('全新对象实例的等价请求不命中前缀（实例无关），哈希仍然相同', () => {
  const counter = new CanonicalCounter();
  try {
    const first = messagesOf(5, '同一份内容');
    const rebuilt = messagesOf(5, '同一份内容');
    counter.watch(rebuilt);
    fingerprint.of({ messages: first, tools: [] });
    assert.equal(fingerprint.of({ messages: rebuilt, tools: [] }), fingerprint.of({ messages: first, tools: [] }));
    assert.equal(counter.take(), 5, '对象身份不同 ⇒ 全部重新规范化（正确性不依赖身份）');
  } finally {
    counter.restore();
  }
});

test('动态 system 尾段每步重建：稳定前缀仍命中，旧尾段已不在新请求里', () => {
  const counter = new CanonicalCounter();
  try {
    const system: ModelMessage = { role: 'system', content: '世界状态' };
    const user: ModelMessage = { role: 'user', content: '任务' };
    const tail1: ModelMessage = { role: 'system', content: 'repo-map 第一版' };
    const assistant: ModelMessage = { role: 'assistant', content: '继续' };
    const tail2: ModelMessage = { role: 'system', content: 'repo-map 第二版' };
    counter.watch([system, user, tail1]);
    const first = { messages: [system, user, tail1], tools: [] };
    const hashedFirst = fingerprint.of(first);
    assert.equal(counter.take(), 3, '首次：全部消息各规范化一次');

    const second = { messages: [system, user, assistant, tail2], tools: [] };
    const hashedSecond = fingerprint.of(second);
    assert.equal(counter.take(), 0, '稳定前缀不再规范化；旧尾段已不在新请求里');
    assert.equal(hashedSecond, referenceOf(second), '尾段重建不改变哈希口径');
    assert.notEqual(hashedSecond, hashedFirst, '尾段内容不同 ⇒ 请求哈希不同');
  } finally {
    counter.restore();
  }
});

test('多条请求序列交错推进时各自命中各自的槽；被淘汰的序列整份重算且结果仍正确', () => {
  const counter = new CanonicalCounter();
  try {
    // 两条序列的首条消息是不同对象 ⇒ 各占一槽；交错推进互不顶替。
    const sessionA = messagesOf(3, 'A');
    const sessionB = messagesOf(3, 'B');
    counter.watch([...sessionA, ...sessionB]);
    fingerprint.of({ messages: sessionA, tools: [] });
    fingerprint.of({ messages: sessionB, tools: [] });
    assert.equal(counter.take(), 6, '两条序列首次各 3 次');
    fingerprint.of({ messages: [...sessionA, ...messagesOf(1, 'A新增')], tools: [] });
    fingerprint.of({ messages: [...sessionB, ...messagesOf(1, 'B新增')], tools: [] });
    assert.equal(counter.take(), 2, '交错推进：稳定前缀都没有重新规范化（各只重算上一步末条）');

    // 槽位上限 4：再放进 4 条不同首消息的序列后，A 的槽被淘汰 ⇒ 再延伸 A 时整份重算。
    for (let index = 0; index < 4; index += 1) fingerprint.of({ messages: messagesOf(2, `另一条序列 ${String(index)}-`), tools: [] });
    const extended = { messages: [...sessionA, ...messagesOf(1, 'A又新增')], tools: [] };
    const hashed = fingerprint.of(extended);
    assert.equal(counter.take(), 3, '被淘汰的序列：3 条旧消息全部重算');
    assert.equal(hashed, referenceOf(extended), '重算的结果与参照一致');
  } finally {
    counter.restore();
  }
});

test('真实回合：相邻两步发给模型的请求共享消息对象，请求哈希只规范化新增消息', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-hash-work-'));
  const counter = new CanonicalCounter();
  try {
    const requests: ModelRequest[] = [];
    /** 进入每一步的模型调用之前，哈希对「旧消息」重新规范化的次数。 */
    const rehashedOld: number[] = [];
    const model: ModelPort = {
      name: 'scripted-steps',
      async generate(request) {
        // 本步的请求哈希已在上一步之后、这次调用之前算完：此刻的计数就是本步重算的旧消息数。
        rehashedOld.push(counter.take());
        counter.watch(request.messages);
        requests.push(request);
        if (requests.length < 3) return { toolCalls: [{ id: `c${String(requests.length)}`, name: 'nop', arguments: {} }] };
        return { text: '完成' };
      },
    };
    const tools: ToolPort = {
      name: 'hash-work-tools',
      list: () => [{ name: 'nop', description: '空操作', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 5,
      model,
      tools,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    });
    await new Agent(await Runtime.createRuntime(config)).runTask('走三步', undefined, undefined, 'hash-work-session');
    assert.equal(requests.length, 3, '两次工具调用 + 一次收尾文本');
    assert.ok((requests[2]?.messages.length ?? 0) > (requests[0]?.messages.length ?? 0), '后面的步确实追加了消息');
    assert.deepEqual(rehashedOld, [0, 1, 1], '第 2、3 步只重算上一步的末条，稳定前缀没有重新规范化');
  } finally {
    counter.restore();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
