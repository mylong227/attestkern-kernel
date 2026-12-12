/**
 * 覆盖补测（同目录其余 unc>5 文件 · 第四批 · 深度边缘）：
 *  - `mcpSecretGuard.ts`：redact / redactError 的凭据形态；
 *  - `executionGraphs.ts`：图形状、重复节点、证书/事件缺失、边语义（悬空/自环/多父/委派不符）、
 *    单根与环检测；
 *  - `disclosurePack/disclosurePacks.ts`：构建期下标/跨会话/悬空绑定，复核期形状/会话/证明；
 *  - `workbenchServer.ts`：`hub.answer` 竞态返回 false、回放结束后的直播直通。
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { afterAll, test } from 'vitest';

import { McpSecretGuard } from '../../../../src/protocols/mcp/mcpSecretGuard.ts';
import { ExecutionGraphs } from '../../../../src/kernel/receipts/executionGraph/executionGraphs.ts';
import { ExecutionCertificates } from '../../../../src/kernel/receipts/executionCertificate/executionCertificates.ts';
import { DisclosurePacks } from '../../../../src/kernel/receipts/disclosurePack/disclosurePacks.ts';
import { EventMerkle } from '../../../../src/kernel/receipts/eventMerkle.ts';
import { WorkbenchServer } from '../../../../src/kernel/workbench/workbenchServer.ts';
import { MemoryStorage } from '../../../../src/index.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ExecutionGraph } from '../../../../src/contracts/ports/receipts/executionGraph.ts';
import type { DisclosurePack } from '../../../../src/contracts/ports/receipts/disclosurePack.ts';
import type { ExecutionCertificate } from '../../../../src/contracts/ports/receipts/executionCertificate.ts';
import type { WorkbenchHub } from '../../../../src/kernel/workbench/workbenchHub.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('McpSecretGuard：已知密钥 / 表单键值 / Bearer 三类形态脱敏', () => {
  const redacted = McpSecretGuard.redact(
    'call failed: access_token=abc123456&code=zzz-999 Authorization: Bearer eyJhbGciOi.xx-yy_zz== known=super-secret-value',
    ['super-secret-value', '   ', undefined],
  );
  assert.ok(!redacted.includes('abc123456'));
  assert.ok(!redacted.includes('zzz-999'));
  assert.ok(!redacted.includes('eyJhbGciOi'));
  assert.ok(!redacted.includes('super-secret-value'));
  assert.match(redacted, /\[redacted\]/u);

  const fromError = McpSecretGuard.redactError(
    Object.assign(new TypeError('access_token=sk-live-123456'), {}),
    [],
  );
  assert.ok(!fromError.message.includes('sk-live-123456'));
  assert.equal(fromError.name, 'TypeError');

  const fromString = McpSecretGuard.redactError('plain string error', []);
  assert.equal(fromString.name, 'Error');
  assert.match(fromString.message, /plain string error/u);
});

/** 造会话事件。 */
const eventOf = (
  sessionId: string,
  seq: number,
  content: string,
  extra: Readonly<Record<string, unknown>> = {},
): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload: { content, ...extra },
});

/** 造一张合法证书。 */
const certificateOf = (events: readonly SessionEvent[]): ReturnType<typeof ExecutionCertificates.build> =>
  ExecutionCertificates.build({ events });

/** 执行图夹具。 */
const graphOf = (
  nodes: readonly { readonly sessionId: string; readonly certificate: unknown }[],
  edges: readonly Record<string, unknown>[] = [],
): ExecutionGraph => ({
  version: 1,
  nodes: nodes as unknown as ExecutionGraph['nodes'],
  edges: edges as unknown as ExecutionGraph['edges'],
  issuedAt: '2026-12-06T00:00:00.000Z',
});

const codesOf = (verdict: ReturnType<typeof ExecutionGraphs.verify>): readonly string[] =>
  verdict.problems.map((problem) => problem.code);

test('ExecutionGraphs：形状守卫与节点语义（重复 / 证书不符 / 缺事件流）', () => {
  assert.deepEqual(
    codesOf(ExecutionGraphs.verify({ version: 2 } as unknown as ExecutionGraph, [])),
    ['MALFORMED_GRAPH'],
  );

  const eventsA = [eventOf('a', 1, 'x')];
  const certA = certificateOf(eventsA);
  const duplicate = graphOf([
    { sessionId: 'a', certificate: certA },
    { sessionId: 'a', certificate: certA },
  ]);
  assert.ok(codesOf(ExecutionGraphs.verify(duplicate, [{ events: eventsA }])).includes('DUPLICATE_SESSION'));

  const mismatched = graphOf([{ sessionId: 'a', certificate: { ...certA, sessionId: 'b' } }]);
  assert.ok(
    codesOf(ExecutionGraphs.verify(mismatched, [{ events: eventsA }])).includes('NODE_CERTIFICATE_INVALID'),
  );

  const missingEvents = graphOf([{ sessionId: 'a', certificate: certA }]);
  assert.ok(
    codesOf(ExecutionGraphs.verify(missingEvents, [])).includes('NODE_CERTIFICATE_INVALID'),
  );

  const brokenCert = graphOf([{ sessionId: 'a', certificate: { ...certA, eventRoot: 'f'.repeat(64) } }]);
  assert.ok(
    codesOf(ExecutionGraphs.verify(brokenCert, [{ events: eventsA }])).includes('NODE_CERTIFICATE_INVALID'),
  );
});

test('ExecutionGraphs：边语义（悬空 / 自环 / 多父 / 委派不符）与单根/环检测', () => {
  const eventsA = [eventOf('a', 1, '委派给 b', { childSessionId: 'b' })];
  const eventsB = [eventOf('b', 1, 'x')];
  const eventsC = [eventOf('c', 1, 'y')];
  const certs = {
    a: certificateOf(eventsA),
    b: certificateOf(eventsB),
    c: certificateOf(eventsC),
  };
  const runs = [{ events: eventsA }, { events: eventsB }, { events: eventsC }];

  const dangling = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
    ],
    [{ parentSessionId: 'a', childSessionId: 'ghost' }],
  );
  assert.ok(codesOf(ExecutionGraphs.verify(dangling, runs)).includes('MISSING_NODE'));

  const selfLoop = graphOf([{ sessionId: 'a', certificate: certs.a }], [
    { parentSessionId: 'a', childSessionId: 'a' },
  ]);
  assert.ok(codesOf(ExecutionGraphs.verify(selfLoop, runs)).includes('CYCLE'));

  const multipleParents = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
      { sessionId: 'c', certificate: certs.c },
    ],
    [
      { parentSessionId: 'a', childSessionId: 'c' },
      { parentSessionId: 'b', childSessionId: 'c' },
    ],
  );
  assert.ok(codesOf(ExecutionGraphs.verify(multipleParents, runs)).includes('MULTIPLE_PARENTS'));

  const delegationMissing = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
    ],
    [{ parentSessionId: 'a', childSessionId: 'b', delegationEventHash: 'f'.repeat(64) }],
  );
  assert.ok(codesOf(ExecutionGraphs.verify(delegationMissing, runs)).includes('DELEGATION_MISMATCH'));

  const delegationNotMentioning = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
    ],
    [
      {
        parentSessionId: 'a',
        childSessionId: 'b',
        delegationEventHash: EventMerkle.leafHash(eventsA[0]!),
      },
    ],
  );
  assert.ok(
    codesOf(ExecutionGraphs.verify(delegationNotMentioning, runs)).includes('DELEGATION_MISMATCH') === false,
    '父事件正文包含子会话 id ⇒ 委派绑定成立',
  );

  const noRoot = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
    ],
    [],
  );
  assert.ok(codesOf(ExecutionGraphs.verify(noRoot, runs)).includes('NO_ROOT'));

  const cyclic = graphOf(
    [
      { sessionId: 'a', certificate: certs.a },
      { sessionId: 'b', certificate: certs.b },
    ],
    [
      { parentSessionId: 'a', childSessionId: 'b' },
      { parentSessionId: 'b', childSessionId: 'a' },
    ],
  );
  const cyclicCodes = codesOf(ExecutionGraphs.verify(cyclic, runs));
  assert.ok(cyclicCodes.includes('NO_ROOT'));
  assert.ok(cyclicCodes.includes('CYCLE'), 'Kahn 拓扑排序必须检出环');
});

/** 披露包构建 runs。 */
const runOf = (
  events: readonly SessionEvent[],
  indices: readonly number[],
  certificate?: ExecutionCertificate,
): { readonly events: readonly SessionEvent[]; readonly indices: readonly number[]; readonly certificate?: ExecutionCertificate } =>
  certificate === undefined ? { events, indices } : { events, indices, certificate };

test('DisclosurePacks.build：下标越界/重复、跨会话事件、悬空绑定与链尾不符', () => {
  const events = [eventOf('a', 1, 'one'), eventOf('a', 2, 'two')];
  assert.throws(
    () => DisclosurePacks.build({ runs: [runOf(events, [2])] }),
    RangeError,
  );
  assert.throws(
    () => DisclosurePacks.build({ runs: [runOf(events, [0, 0])] }),
    /披露下标重复/u,
  );

  const crossSession = [eventOf('a', 1, 'one'), eventOf('b', 2, 'two')];
  assert.throws(
    () =>
      DisclosurePacks.build({
        runs: [
          {
            events: crossSession,
            indices: [0],
            certificate: certificateOf([eventOf('a', 1, 'one')]),
          },
        ],
      }),
    /事件流跨会话/u,
  );

  const certBound = ExecutionCertificates.build({
    events,
    receipt: { issuerId: 'issuer-x', receiptCount: 5, tailHash: 'f'.repeat(64) },
  });
  const foreignReceipts = [
    {
      payload: {
        receiptId: 'r1',
        issuerId: 'issuer-x',
        sessionId: 'other',
        seq: 1,
        timestamp: '2026-12-06T00:00:00.000Z',
        previousReceiptHash: '0'.repeat(64),
        action: { kind: 'checkpoint', label: 'cp', eventCount: 1 },
      },
      signature: null,
      anchors: [],
    },
  ] as never;
  assert.throws(
    () =>
      DisclosurePacks.build({
        runs: [runOf(events, [0], certBound)],
        receipts: foreignReceipts,
      }),
    /悬空承诺/u,
  );

  const certSmall = ExecutionCertificates.build({
    events,
    receipt: { issuerId: 'issuer-x', receiptCount: 1, tailHash: 'f'.repeat(64) },
  });
  assert.throws(
    () =>
      DisclosurePacks.build({
        runs: [runOf(events, [0], certSmall)],
        receipts: foreignReceipts,
      }),
    /链尾不匹配/u,
  );
});

test('DisclosurePacks.verify：形状/重复会话/证书形状/跨会话/证明非法', () => {
  const events = [eventOf('a', 1, 'one'), eventOf('a', 2, 'two')];
  const certificate = certificateOf(events);
  const good: DisclosurePack = DisclosurePacks.build({
    runs: [runOf(events, [0, 1])],
    exportedAt: '2026-12-06T00:00:00.000Z',
  });
  assert.equal(DisclosurePacks.verify(good).ok, true);

  assert.deepEqual(
    DisclosurePacks.verify({ kind: 'wrong' } as unknown as DisclosurePack).problems.map((problem) => problem.code),
    ['MALFORMED_PACK'],
  );

  const duplicate: DisclosurePack = {
    ...good,
    sessions: [good.sessions[0]!, good.sessions[0]!],
  };
  assert.ok(
    DisclosurePacks.verify(duplicate).problems.some((problem) => problem.code === 'DUPLICATE_SESSION'),
  );

  const badCert: DisclosurePack = {
    ...good,
    sessions: [{ ...good.sessions[0]!, certificate: {} as never }],
  };
  assert.ok(
    DisclosurePacks.verify(badCert).problems.some((problem) => problem.code === 'CERTIFICATE_INVALID'),
  );

  const wrongSessionCert: DisclosurePack = {
    ...good,
    sessions: [{ ...good.sessions[0]!, certificate: { ...certificate, sessionId: 'b' } }],
  };
  assert.ok(
    DisclosurePacks.verify(wrongSessionCert).problems.some((problem) => problem.code === 'SESSION_MISMATCH'),
  );

  const badIndex: DisclosurePack = {
    ...good,
    sessions: [
      {
        ...good.sessions[0]!,
        disclosed: [
          {
            event: events[0]!,
            proof: { index: 9, eventCount: 2, siblings: [], root: certificate.eventRoot },
          },
        ],
      },
    ],
  };
  assert.ok(
    DisclosurePacks.verify(badIndex).problems.some((problem) => problem.code === 'PROOF_INVALID'),
  );

  const foreignEvent: DisclosurePack = {
    ...good,
    sessions: [
      {
        ...good.sessions[0]!,
        disclosed: [
          {
            event: eventOf('b', 1, 'foreign'),
            proof: EventMerkle.proveEvent(events, 0),
          },
        ],
      },
    ],
  };
  assert.ok(
    DisclosurePacks.verify(foreignEvent).problems.some((problem) => problem.code === 'SESSION_MISMATCH'),
  );

  const tamperedProof: DisclosurePack = {
    ...good,
    sessions: [
      {
        ...good.sessions[0]!,
        disclosed: [
          {
            event: events[0]!,
            proof: { ...EventMerkle.proveEvent(events, 0), root: 'f'.repeat(64) },
          },
        ],
      },
    ],
  };
  assert.ok(
    DisclosurePacks.verify(tamperedProof).problems.some((problem) => problem.code === 'PROOF_INVALID'),
  );
});

test('WorkbenchServer：hub.answer 竞态返回 false ⇒ 409；回放结束后直播事件直通', async () => {
  const storage = new MemoryStorage();
  const hub = {
    pendingAsk: () => ({
      questions: [{ id: 'q1', question: '继续？' }],
    }),
    answer: () => false,
    sessionInfos: () => [],
    eventsOf: () => [],
    subscribe: () => () => undefined,
    emit: () => undefined,
  } as unknown as WorkbenchHub;
  const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const response = await fetch(`${base}/api/sessions/sess-race/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: [] }] }),
    });
    assert.equal(response.status, 409, 'pendingAsk 与 answer 之间被消费 ⇒ 409 而非 200');
  } finally {
    await server.close();
  }

  const liveServer = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0 },
  });
  const liveAddress = await liveServer.listen();
  const port = (liveAddress as unknown as AddressInfo).port;
  try {
    const stream = await fetch(`http://127.0.0.1:${String(port)}/api/sessions/sess-live/events`, {
      headers: { accept: 'text/event-stream' },
    });
    assert.equal(stream.status, 200);
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    // 先等回放结束（首行 retry），再发一条直播事件 —— 必须直通而不是落进缓冲。
    while (!text.includes('retry: 3000')) {
      const next = await reader.read();
      if (next.done === true) break;
      text += decoder.decode(next.value, { stream: true });
    }
    liveServer.hub.emit(eventOf('sess-live', 1, 'live-after-replay'));
    const deadline = Date.now() + 3_000;
    while (!text.includes('live-after-replay') && Date.now() < deadline) {
      const next = await reader.read();
      if (next.done === true) break;
      text += decoder.decode(next.value, { stream: true });
    }
    assert.match(text, /live-after-replay/u);
    await reader.cancel().catch(() => undefined);
  } finally {
    await liveServer.close();
  }
});

