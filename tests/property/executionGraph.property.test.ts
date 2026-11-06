/**
 * 属性判据：执行图结构（M15）。
 *
 * 对随机树断言：合法谱系可通过；删一条边会出现多根；注入环必被拒；
 * 任一子运行事件被改则该节点证书复核失败。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/index.ts';
import {
  buildExecutionGraph,
  eventLeafHash,
  verifyExecutionGraph,
} from '../../src/receipts.ts';
import { property } from './harness.ts';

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

test('math.graph.tree：随机树可复核，删边/加环/改事件必红', () => {
  property('执行图随机树', 0x6711, 40, (random) => {
    const childCount = random.int(1, 5);
    const children = Array.from({ length: childCount }, (_, index) => `c${String(index)}`);
    const parent = [
      eventOf('root', 1, { content: 'go' }),
      ...children.map((child, index) =>
        eventOf('root', index + 2, { childSessionId: child }, 'tool_result'),
      ),
    ];
    const runs = [
      { events: parent },
      ...children.map((child) => ({ events: [eventOf(child, 1, { content: child })] })),
    ];
    const edges = children.map((child, index) => ({
      parentSessionId: 'root',
      childSessionId: child,
      delegationEventHash: eventLeafHash(parent[index + 1]!),
    }));
    const graph = buildExecutionGraph({ runs, edges, issuedAt: '2026-11-06T00:00:00.000Z' });
    assert.equal(verifyExecutionGraph(graph, runs).ok, true);

    // 删一条边：子节点变根 ⇒ 多根。
    const missing = verifyExecutionGraph({ ...graph, edges: edges.slice(1) }, runs);
    assert.equal(missing.ok, false);
    assert.ok(missing.problems.some((problem) => problem.code === 'NO_ROOT'));

    // 加环：root → c0 已有，再 c0 → root。
    const cyclic = verifyExecutionGraph(
      {
        ...graph,
        edges: [...edges, { parentSessionId: children[0]!, childSessionId: 'root' }],
      },
      runs,
    );
    assert.equal(cyclic.ok, false);

    // 改子事件：节点证书复核失败。
    const tamperedRuns = runs.map((run, index) =>
      index === 1
        ? { events: [{ ...run.events[0]!, payload: { content: 'evil' } }] }
        : run,
    );
    assert.equal(verifyExecutionGraph(graph, tamperedRuns).ok, false);
  });
});
