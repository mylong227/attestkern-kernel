/**
 * wave5 sweep：协议小件——MRTR requestState HMAC 编解码、MRTR 输入问答、
 * AG-UI 完整事件流（开始/快照/取消/错误收尾）。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'vitest';

import { McpMrtrAnswers } from '../../../../src/protocols/mcp/mcpMrtrAnswers.ts';
import { McpRequestStateCodec } from '../../../../src/protocols/mcp/mcpRequestStateCodec.ts';
import { AgUiEventStream } from '../../../../src/protocols/agui/aguiEventStream.ts';
import type { McpInputHandler, McpInputResponse } from '../../../../src/contracts/ports/mcp/mcpInputHandler.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AgUiEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiEvent.ts';

const base64url = (text: string): string =>
  Buffer.from(text, 'utf8').toString('base64url');

const signedState = (secret: string, payload: unknown): string => {
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac('sha256', secret).update(body, 'ascii').digest('base64url');
  return `${body}.${signature}`;
};

const eventOf = (id: string, type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id,
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  type,
  payload,
});

class StubInputHandler implements McpInputHandler {
  public readonly seen: (readonly { readonly id: string }[])[] = [];
  public responses: readonly McpInputResponse[] = [];

  public async resolve(requests: readonly { readonly id: string }[]): Promise<readonly McpInputResponse[]> {
    this.seen.push(requests);
    return this.responses;
  }
}

test('requestState：空密钥 fail-closed；摘要对键序稳定', () => {
  assert.throws(() => new McpRequestStateCodec('   '), /不得为空/u);
  assert.equal(
    McpRequestStateCodec.digestOf({ b: 1, a: [2, { d: 3, c: 4 }] }),
    McpRequestStateCodec.digestOf({ a: [2, { c: 4, d: 3 }], b: 1 }),
  );
  assert.notEqual(
    McpRequestStateCodec.digestOf({ a: 1 }),
    McpRequestStateCodec.digestOf({ a: 2 }),
  );
  assert.equal(McpRequestStateCodec.digestOf(undefined), McpRequestStateCodec.digestOf(null));
  assert.notEqual(McpRequestStateCodec.digestOf([1, 2]), McpRequestStateCodec.digestOf([2, 1]));
});

test('requestState：seal/open 成功绑定方法 + 摘要 + TTL', () => {
  let now = 1_000;
  const codec = new McpRequestStateCodec('secret', 500, () => now);
  const digest = McpRequestStateCodec.digestOf({ name: 'tool' });
  const state = codec.seal('tools/call', digest, { answer: 42 });
  assert.match(state, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
  assert.deepEqual(codec.open(state, 'tools/call', digest), { ok: true, data: { answer: 42 } });

  now = 1_501;
  const expired = codec.open(state, 'tools/call', digest);
  assert.equal(expired.ok, false);
  assert.match(expired.ok ? '' : expired.reason, /已过期/u);
});

test('requestState：格式 / 验签 / 方法 / 摘要 / 版本 / 有效期错误都可区分', () => {
  const codec = new McpRequestStateCodec('secret', 5_000, () => 0);
  const digest = McpRequestStateCodec.digestOf({ q: 1 });
  const good = codec.seal('m', digest, { ok: 1 });

  for (const state of ['', 'nodot', '.onlysig', 'body.']) {
    const opened = codec.open(state, 'm', digest);
    assert.equal(opened.ok, false);
  }
  const tampered = codec.open(`${good.slice(0, -1)}X`, 'm', digest);
  assert.match(tampered.ok ? '' : tampered.reason, /验签失败|格式非法|载荷/u);

  const wrongMethod = codec.open(good, 'other', digest);
  assert.match(wrongMethod.ok ? '' : wrongMethod.reason, /方法不匹配/u);
  const wrongDigest = codec.open(good, 'm', 'other');
  assert.match(wrongDigest.ok ? '' : wrongDigest.reason, /参数不匹配/u);

  const noExpiry = codec.open(signedState('secret', { v: 1, method: 'm', digest }), 'm', digest);
  assert.match(noExpiry.ok ? '' : noExpiry.reason, /缺少有效期/u);
  const badVersion = codec.open(signedState('secret', { v: 2, exp: 9, method: 'm', digest }), 'm', digest);
  assert.match(badVersion.ok ? '' : badVersion.reason, /版本不支持/u);
  const nullPayload = codec.open(signedState('secret', null), 'm', digest);
  assert.match(nullPayload.ok ? '' : nullPayload.reason, /形状非法/u);
  const arrayPayload = codec.open(signedState('secret', [1, 2]), 'm', digest);
  assert.match(arrayPayload.ok ? '' : arrayPayload.reason, /版本不支持/u);
  const garbageBody = base64url('{{{');
  const garbageSignature = createHmac('sha256', 'secret').update(garbageBody, 'ascii').digest('base64url');
  const unparsable = codec.open(`${garbageBody}.${garbageSignature}`, 'm', digest);
  assert.match(unparsable.ok ? '' : unparsable.reason, /载荷不可解析/u);
});

test('mrtr：requestsOf 兼容数组 / 对象映射 / 非法值', () => {
  assert.deepEqual(McpMrtrAnswers.requestsOf(undefined), []);
  assert.deepEqual(McpMrtrAnswers.requestsOf('x'), []);

  const fromArray = McpMrtrAnswers.requestsOf([
    { params: { prompt: 'question' } },
    { id: 'custom', message: 'hello' },
    { requestId: 7 },
    { key: 'k', description: 'desc' },
  ]);
  assert.deepEqual(
    fromArray.map((request) => request.id),
    ['0', 'custom', '2', 'k'],
  );
  assert.equal(fromArray[0]?.prompt, 'question');
  assert.equal(fromArray[1]?.prompt, 'hello');
  assert.equal(fromArray[2]?.prompt, undefined);
  assert.equal(fromArray[3]?.prompt, 'desc');

  const fromMap = McpMrtrAnswers.requestsOf({ a: { prompt: 'p' }, b: 'not-object' });
  assert.deepEqual(
    fromMap.map((request) => request.id),
    ['a', 'b'],
  );
  assert.equal(fromMap[1]?.prompt, undefined);
});

test('mrtr：responsesFor 空请求 / 未注入 / 缺回答 / 三种回答形状', async () => {
  const empty = new McpMrtrAnswers(undefined);
  assert.equal(await empty.responsesFor([]), undefined);
  await assert.rejects(() => empty.responsesFor([{ id: 'a', raw: {} }]), /MCP_INPUT_REQUIRED/u);

  const handler = new StubInputHandler();
  const answers = new McpMrtrAnswers(handler);
  handler.responses = [{ id: 'a', value: 'yes' }];
  assert.deepEqual(await answers.responsesFor([{ id: 'a', raw: {} }]), {
    a: { action: 'accept', content: { answer: 'yes' } },
  });
  assert.equal(handler.seen.length, 1);

  handler.responses = [{ id: 'a', value: { action: 'edit', content: 'x' } }];
  assert.deepEqual(await answers.responsesFor([{ id: 'a', raw: {} }]), {
    a: { action: 'edit', content: 'x' },
  });

  handler.responses = [{ id: 'a', value: { notAction: true } }];
  assert.deepEqual(await answers.responsesFor([{ id: 'a', raw: {} }]), {
    a: { action: 'accept', content: { answer: { notAction: true } } },
  });

  handler.responses = [];
  await assert.rejects(
    () => answers.responsesFor([{ id: 'a', raw: {} }, { id: 'b', raw: {} }]),
    /缺少回答：a, b/u,
  );
});

const collect = async (stream: AsyncIterable<AgUiEvent>): Promise<AgUiEvent[]> => {
  const out: AgUiEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
};

const asyncEvents = (events: readonly SessionEvent[]): AsyncIterable<SessionEvent> => ({
  async *[Symbol.asyncIterator]() {
    for (const event of events) yield event;
  },
});

test('aguiStream：完整 run 顺序（STARTED → STEP → 快照 → 事件 → FINISHED）', async () => {
  const stream = new AgUiEventStream({
    threadId: 't',
    runId: 'r',
    messages: [{ role: 'user', content: 'hi' }],
    initialState: { plan: 1 },
  });
  const events = await collect(
    stream.run(asyncEvents([eventOf('e1', 'user', { text: 'hello' })])),
  );
  assert.equal(events[0]?.type, 'RUN_STARTED');
  assert.equal(events[1]?.type, 'STEP_STARTED');
  assert.equal(events[2]?.type, 'MESSAGES_SNAPSHOT');
  assert.equal(events[3]?.type, 'STATE_SNAPSHOT');
  assert.equal(events.at(-2)?.type, 'STEP_FINISHED');
  assert.equal(events.at(-1)?.type, 'RUN_FINISHED');
});

test('aguiStream：未开始时已取消 ⇒ STEP_FINISHED + RUN_ERROR(CANCELLED)', async () => {
  const stream = new AgUiEventStream({ threadId: 't', runId: 'r' });
  const controller = new AbortController();
  controller.abort();
  const events = await collect(stream.run(asyncEvents([]), controller.signal));
  assert.deepEqual(
    events.map((event) => event.type),
    ['RUN_STARTED', 'STEP_STARTED', 'STEP_FINISHED', 'RUN_ERROR'],
  );
  const error = events.at(-1);
  assert.equal(error?.type === 'RUN_ERROR' ? error.code : undefined, 'CANCELLED');
});

test('aguiStream：迭代中途取消 ⇒ 取消收尾；抛错 ⇒ RUN_ERROR（取消可分类）', async () => {
  const stream = new AgUiEventStream({ threadId: 't', runId: 'r' });
  const controller = new AbortController();
  const cancelling = asyncEvents([eventOf('e1', 'user', { text: 'x' })]);
  const events = await collect(
    stream.run(
      {
        async *[Symbol.asyncIterator]() {
          yield eventOf('e1', 'user', { text: 'x' });
          controller.abort();
          for await (const event of cancelling) yield event;
        },
      },
      controller.signal,
    ),
  );
  assert.equal(events.at(-1)?.type, 'RUN_ERROR');
  assert.equal(events.at(-1)?.type === 'RUN_ERROR' ? (events.at(-1) as { readonly code?: string })?.code : '', 'CANCELLED');

  const failing = new AgUiEventStream({ threadId: 't', runId: 'r' });
  const failure = await collect(
    failing.run({
      async *[Symbol.asyncIterator]() {
        throw new Error('boom');
        yield eventOf('unreachable', 'user', {});
      },
    }),
  );
  assert.equal(failure.at(-1)?.type, 'RUN_ERROR');
  assert.equal(failure.at(-1)?.type === 'RUN_ERROR' ? (failure.at(-1) as { readonly message?: string })?.message : '', 'boom');
});
