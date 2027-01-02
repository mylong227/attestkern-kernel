/**
 * 统一审批摘要投影（SA-02）：从已分类意图投影宿主可读摘要。
 * 覆盖陈述的三档风险措辞与理由括注，以及独立维度轴的投影口径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ApprovalSummaries } from '../../src/kernel/core/approvalSummaries.ts';
import type { ToolIntent } from '../../src/contracts/ports/security/toolIntent/toolIntent.ts';

const intentOf = (overrides: Partial<ToolIntent>): ToolIntent => ({
  tool: 'write_file',
  kind: 'write',
  risk: 'medium',
  reasons: [],
  ...overrides,
});

test('SA-02：高风险与带理由的意图在陈述中如实呈现', () => {
  const high = ApprovalSummaries.of(intentOf({ kind: 'exec', risk: 'high', tool: 'shell' }), 'npm test');
  assert.equal(high.effectClass, 'PRIVILEGED_ACTUATE');
  assert.match(high.statement, /执行命令「npm test」——高风险动作/u);

  const reasoned = ApprovalSummaries.of(
    intentOf({ reasons: ['plan 模式默认禁止写入', '路径在受保护目录'] }),
    'docs/plan.md',
  );
  assert.match(reasoned.statement, /——需确认（plan 模式默认禁止写入；路径在受保护目录）$/u);
});

test('SA-02：独立维度轴按意图类别投影，不压成单一枚举', () => {
  const read = ApprovalSummaries.of(intentOf({ kind: 'read', risk: 'low', tool: 'read_file' }), 'a.ts');
  assert.deepEqual(read.axes, { readOnly: true, touchesNetwork: false, writesFiles: false, mutatesState: false });
  assert.equal(read.effectClass, 'READ_ONLY');

  const network = ApprovalSummaries.of(intentOf({ kind: 'network', tool: 'web_fetch' }), 'https://example.com');
  assert.deepEqual(network.axes, { readOnly: false, touchesNetwork: true, writesFiles: false, mutatesState: true });

  const del = ApprovalSummaries.of(intentOf({ kind: 'delete', risk: 'high', tool: 'remove_path' }), 'a.ts');
  assert.equal(del.axes.writesFiles, true);
  assert.equal(del.axes.mutatesState, true);
});
