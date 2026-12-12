/**
 * 契约测试：执行图（多运行/子代理谱系，M15）。
 *
 * 锁四类承诺：
 *  1. 节点证书逐张可复核（事件流完整/顺序/会话）；
 *  2. 委派边必须锚定到父事件流里的真实事件（哈希 + 子会话 id）；
 *  3. 结构必须是单根树（无环、每个子节点一个父）；
 *  4. 图签名可离线验（无信任根如实标未证明），事后增删节点/边会被验签拒绝。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { JoseReceiptSigner, type SessionEvent } from '../../src/index.ts';
import {
  EventMerkle,
  ExecutionGraphs,
  type ExecutionGraph,
} from '../../src/receipts.ts';

const eventOf = (
  sessionId: string,
  seq: number,
  payload: Record<string, unknown>,
  type: SessionEvent['type'] = 'system',
): SessionEvent => {
  return {
    id: `${sessionId}-e${String(seq)}`,
    type,
    sessionId,
    timestamp: '2026-11-06T00:00:00.000Z',
    seq,
    payload,
  };
}

/** 父会话：一条委派事件（tool_result 携带子会话 id）。 */
const parentEvents = (childIds: readonly string[]): SessionEvent[] => {
  return childIds.map((childId, index) =>
    eventOf('root', index + 1, { childSessionId: childId, output: 'spawned' }, 'tool_result'),
  );
}

const childEvents = (sessionId: string, count = 3): SessionEvent[] => {
  return Array.from({ length: count }, (_, index) =>
    eventOf(sessionId, index + 1, { content: `${sessionId}-${String(index)}` }),
  );
}

test('m15-graph-tree：单根 + 两个子运行的谱系可复核', () => {
  const root = [eventOf('root', 1, { content: 'go' }), ...parentEvents(['c1', 'c2'])];
  const runs = [
    { events: root },
    { events: childEvents('c1') },
    { events: childEvents('c2') },
  ];
  const delegation = root.filter((event) => event.type === 'tool_result');
  const edges = [
    { parentSessionId: 'root', childSessionId: 'c1', delegationEventHash: EventMerkle.leafHash(delegation[0]!) },
    { parentSessionId: 'root', childSessionId: 'c2', delegationEventHash: EventMerkle.leafHash(delegation[1]!) },
  ];
  const graph = ExecutionGraphs.build({ runs, edges, issuedAt: '2026-11-06T00:00:00.000Z' });
  const verdict = ExecutionGraphs.verify(graph, runs);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
});

test('m15-graph-tamper：子事件被改 / 委派哈希错位 / 缺事件流都被拒', () => {
  const root = parentEvents(['c1']);
  const runs = [{ events: root }, { events: childEvents('c1') }];
  const edge = {
    parentSessionId: 'root',
    childSessionId: 'c1',
    delegationEventHash: EventMerkle.leafHash(root[0]!),
  };
  const graph = ExecutionGraphs.build({ runs, edges: [edge], issuedAt: '2026-11-06T00:00:00.000Z' });

  const tamperedChild = childEvents('c1').map((event, index) =>
    index === 1 ? { ...event, payload: { content: 'evil' } } : event,
  );
  const tamperedVerdict = ExecutionGraphs.verify(graph, [
    { events: root },
    { events: tamperedChild },
  ]);
  assert.equal(tamperedVerdict.ok, false);
  assert.ok(tamperedVerdict.problems.some((problem) => problem.code === 'NODE_CERTIFICATE_INVALID'));

  const badEdge = ExecutionGraphs.verify(
    { ...graph, edges: [{ ...edge, delegationEventHash: '0'.repeat(64) }] },
    runs,
  );
  assert.equal(badEdge.ok, false);
  assert.ok(badEdge.problems.some((problem) => problem.code === 'DELEGATION_MISMATCH'));

  const missingRun = ExecutionGraphs.verify(graph, [{ events: root }]);
  assert.equal(missingRun.ok, false);
  assert.ok(missingRun.problems.some((problem) => problem.code === 'NODE_CERTIFICATE_INVALID'));
});

test('m15-graph-structure：多父/环/多根被拒', () => {
  const runs = [
    { events: [eventOf('a', 1, { content: 'a' })] },
    { events: [eventOf('b', 1, { content: 'b' })] },
    { events: [eventOf('c', 1, { content: 'c' })] },
  ];
  const base = ExecutionGraphs.build({
    runs,
    edges: [],
    issuedAt: '2026-11-06T00:00:00.000Z',
  });

  const twoParents: ExecutionGraph = {
    ...base,
    edges: [
      { parentSessionId: 'a', childSessionId: 'c' },
      { parentSessionId: 'b', childSessionId: 'c' },
    ],
  };
  const multi = ExecutionGraphs.verify(twoParents, runs);
  assert.ok(multi.problems.some((problem) => problem.code === 'MULTIPLE_PARENTS'));

  const cycle: ExecutionGraph = {
    ...base,
    edges: [
      { parentSessionId: 'a', childSessionId: 'b' },
      { parentSessionId: 'b', childSessionId: 'a' },
      { parentSessionId: 'a', childSessionId: 'c' },
    ],
  };
  const cyclic = ExecutionGraphs.verify(cycle, runs);
  assert.ok(cyclic.problems.some((problem) => problem.code === 'CYCLE'));
  assert.ok(cyclic.problems.some((problem) => problem.code === 'NO_ROOT'));

  const multiRoot = ExecutionGraphs.verify(base, runs);
  assert.ok(multiRoot.problems.some((problem) => problem.code === 'NO_ROOT'));
});

test('m15-graph-signature：图签名可离线验，事后加节点被拒，无信任根如实标未证明', async () => {
  const signer = await JoseReceiptSigner.create({ kid: 'graph-kid' });
  const trustStore = { 'graph-kid': signer.publicSpki() };
  const root = parentEvents(['c1']);
  const runs = [{ events: root }, { events: childEvents('c1') }];
  const graph = ExecutionGraphs.build({
    runs,
    edges: [
      {
        parentSessionId: 'root',
        childSessionId: 'c1',
        delegationEventHash: EventMerkle.leafHash(root[0]!),
      },
    ],
    issuedAt: '2026-11-06T00:00:00.000Z',
  });
  const signed = await ExecutionGraphs.sign(graph, signer);
  assert.equal(ExecutionGraphs.verify(signed, runs, { trustStore }).ok, true);
  assert.ok(
    ExecutionGraphs.verify(signed, runs).problems.some(
      (problem) => problem.code === 'UNPROVEN_ORIGIN',
    ),
  );

  const forged = {
    graph: {
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          sessionId: 'c1',
          certificate: graph.nodes[1]!.certificate,
        },
      ],
    },
    signature: signed.signature,
  };
  const forgedVerdict = ExecutionGraphs.verify(forged, runs, { trustStore });
  assert.equal(forgedVerdict.ok, false);
  assert.ok(forgedVerdict.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('CR2 M11：委派事件里的子会话 id 必须**完全相等**（sess-1 不得命中 sess-10）', () => {
  const root = [eventOf('root', 1, { note: 'sess-10' }, 'tool_result')];
  const runs = [{ events: root }, { events: childEvents('sess-1') }];
  const edge = {
    parentSessionId: 'root',
    childSessionId: 'sess-1',
    delegationEventHash: EventMerkle.leafHash(root[0]!),
  };
  const graph = ExecutionGraphs.build({ runs, edges: [edge], issuedAt: '2026-11-06T00:00:00.000Z' });
  const verdict = ExecutionGraphs.verify(graph, runs);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'DELEGATION_MISMATCH'));
});
