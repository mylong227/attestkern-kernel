/**
 * 协议/自治域的资源上限判据（2026-12-05 CR P2）。
 *
 *  - `LineTransport`：单行超限必须断开传输（拒绝整行解析放大内存）；
 *  - `WorkflowGuard`：模型自拟正则源超长必须在校验期拒绝（缩小 ReDoS 面）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { WorkflowStep } from '../../src/contracts/ports/autonomy/workflowStep.ts';
import { WorkflowGuard } from '../../src/kernel/autonomy/workflowGuard.ts';
import { LineTransport } from '../../src/kernel/transport/lineTransport.ts';

test('LineTransport：超长行触发 EOF 结算且不解析消息', async () => {
  let gone = false;
  let received = 0;
  const transport = new LineTransport(
    (onLine) => { onLine('x'.repeat(LineTransport.MAX_LINE_CHARS + 1)); },
    () => undefined,
  );
  transport.onMessage(() => { received += 1; });
  transport.setOnAllClientsGone(() => { gone = true; });
  // 构造期到达的 EOF 由 setOnAllClientsGone 以微任务补投（不丢事件）。
  await Promise.resolve();
  assert.equal(received, 0);
  assert.equal(gone, true, '超长帧必须被当作致命帧并断开（而不是 parse 8 MiB JSON）');
});

test('WorkflowGuard：outputMatches 超过长度上限即拒绝', () => {
  const steps = [
    { id: 'a', kind: 'tool', tool: 'noop' },
    {
      id: 'b',
      kind: 'tool',
      tool: 'noop',
      dependsOn: ['a'],
      when: { step: 'a', status: 'done', outputMatches: 'a'.repeat(WorkflowGuard.MAX_PATTERN_CHARS + 1) },
    },
  ] as unknown as WorkflowStep[];
  assert.throws(() => WorkflowGuard.validate(steps), /过长/u);
});

test('WorkflowGuard：匹配输入被截到上限（不把整段产出交给正则）', () => {
  const guard = { step: 'a', status: 'done' as const, outputMatches: 'z$' };
  const statuses = new Map([['a', 'done' as const]]);
  const huge = `${'x'.repeat(WorkflowGuard.MAX_MATCH_CHARS + 10)}z`;
  const verdict = WorkflowGuard.decide(guard, statuses, { a: huge });
  assert.equal(verdict.run, false, '截断后 z 不在末尾 ⇒ 不匹配（证明未用整段原文匹配）');
});
