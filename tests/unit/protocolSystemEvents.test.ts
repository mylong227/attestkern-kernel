/** 协议映射器的 system 事件可见性（2026-11-07 审计 P1-52 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AcpEventMapper } from '../../src/protocols/acp/acpEventMapper.ts';
import { AgUiEventMapper } from '../../src/protocols/agui/aguiEventMapper.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const systemEvent = (content: string): SessionEvent => ({
  id: 'e-system',
  type: 'system',
  sessionId: 's',
  timestamp: '2026-11-07T00:00:00.000Z',
  payload: { content },
});

test('ACP：回合失败通知（【…】）对客户端可见，内部提示不外泄', () => {
  const mapper = new AcpEventMapper();
  const visible = mapper.map(systemEvent('【回合失败】模型超时'));
  assert.equal(visible.length, 1);
  assert.match(JSON.stringify(visible), /回合失败/u);
  assert.deepEqual(mapper.map(systemEvent('repo-map: src/a.ts')), []);
});

test('AG-UI：回合失败通知（【…】）映射为 CUSTOM 事件，内部提示不外泄', () => {
  const mapper = new AgUiEventMapper({ threadId: 't', runId: 'r' });
  const visible = mapper.map(systemEvent('【预算熔断】成本达上限'));
  assert.equal(visible.length, 1);
  assert.equal(visible[0]?.type, 'CUSTOM');
  assert.deepEqual(mapper.map(systemEvent('planning directive v3')), []);
});
