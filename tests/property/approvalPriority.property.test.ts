import assert from 'node:assert/strict';
import { test } from 'vitest';
import { RuleApproval, type ApprovalPort } from '../../src/index.ts';
import { rng } from './harness.ts';

const request = { sessionId: 'approval', toolName: 'shell', target: 'echo probe' };

test('审批优先级与规则顺序无关，拒绝不能触发询问，未命中的规则不参与裁决', async () => {
  const random = rng(5731);
  for (let sample = 0; sample < 128; sample += 1) {
    const decisions = Array.from({ length: random.int(0, 8) }, () =>
      random.pick(['allow', 'ask', 'deny'] as const));
    for (const order of [decisions, [...decisions].reverse()]) {
      let asks = 0;
      const port: ApprovalPort = new RuleApproval({
        rules: [
          { toolName: 'other', decision: 'deny' },
          ...order.map((decision) => ({ toolName: request.toolName, decision })),
        ],
        askHandler: async () => { asks += 1; return 'deny'; },
      });
      const onlyAllows = decisions.length > 0 && decisions.every((decision) => decision === 'allow');
      assert.equal(await port.decide(request), onlyAllows ? 'allow' : 'deny', JSON.stringify(order));
      assert.equal(asks, Number(decisions.includes('ask') && !decisions.includes('deny')), JSON.stringify(order));
    }
  }
});

test('审批命令前缀只匹配完整词，增加同词后缀不能扩大权限', async () => {
  const random = rng(5732);
  for (let sample = 0; sample < 64; sample += 1) {
    const commandPrefix = `probe${String(random.int(1, 999))}`;
    const port: ApprovalPort = new RuleApproval({
      rules: [{ toolName: request.toolName, commandPrefix, decision: 'allow' }],
    });
    for (const separator of [' ', '\t', '  ']) {
      const target = ` ${commandPrefix}${separator}status `;
      assert.equal(await port.decide({ ...request, target }), 'allow', target);
    }
    assert.equal(await port.decide({ ...request, target: `${commandPrefix}x status` }), 'deny');
  }
});
