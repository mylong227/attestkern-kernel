/**
 * 覆盖补测（wave6 / 记录与子代理边角）：
 *  - `SessionRecorder.rewindTo` 的回合起点收缩 + 广播监听器抛错隔离；
 *  - `ToolCallPairs` 的非法 payload/重复结果/payload 非对象；
 *  - `SubagentEventBridge` 收集上限丢弃最旧；
 *  - `StepAuthorizationGate` 的签发/消费失败与成功；
 *  - `VariableChannelTool`、`SubagentTree`、`ToolSubset` 的边界。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { ToolCallPairs } from '../../../../src/kernel/core/toolCallPairs.ts';
import { StepAuthorizationGate } from '../../../../src/kernel/core/loop/stepAuthorizationGate.ts';
import { SubagentEventBridge } from '../../../../src/kernel/subagent/subagentEventBridge.ts';
import { VariableChannelTool } from '../../../../src/kernel/subagent/variableChannelTool.ts';
import { SubagentTree } from '../../../../src/kernel/subagent/subagentTree.ts';
import { ToolSubset } from '../../../../src/kernel/subagent/toolSubset.ts';
// import removed '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { AuthorizationLedger } from '../../../../src/kernel/receipts/authorizationLedger.ts';
import { AuthorizationLedgerError } from '../../../../src/kernel/receipts/authorizationLedger/authorizationLedgerError.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const SESSION = 's-wave6-records';

const eventOf = (id: string, type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id,
  type,
  sessionId: SESSION,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

test('SessionRecorder：广播监听器抛错不传播；rewindTo 收缩回合起点并续编 seq', () => {
  const throwingEvents: EventPort = {
    name: 'boom',
    emit: () => {
      throw new Error('监听器炸了');
    },
  };
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), throwingEvents, SESSION);
  assert.doesNotThrow(() => recorder.system('仍然要记录'));
  assert.equal(recorder.allEvents().length, 1);
  recorder.markTurnStart();

  recorder.system('第二条');
  const removed = recorder.rewindTo(0);
  assert.equal(removed >= 1, true);
  assert.equal(recorder.allEvents().length, 0);
  recorder.system('回卷后');
  assert.equal(recorder.allEvents().at(-1)?.seq, 1);
});

test('ToolCallPairs.of：非法 payload、非字符串 callId、重复结果、payload 非对象都不抛', () => {
  const events: SessionEvent[] = [
    eventOf('e0', 'tool_call', { callId: 1, name: 'read_file' }),
    eventOf('e1', 'tool_call', null),
    eventOf('e2', 'tool_result', { callId: 'c1', ok: true, output: 'a' }),
    eventOf('e3', 'tool_result', { callId: 'c1', ok: false, error: 'b' }),
    eventOf('e4', 'tool_result', 'not-object'),
  ];
  const pairs = ToolCallPairs.of(events);
  assert.equal(pairs.duplicateResultCount(), 1);
  assert.equal(pairs.pairs().length, 0);
  assert.equal(pairs.hasSuccessfulTool(), false, '无有效配对调用时不得声称有成功工具');

  const sparse = new Array<SessionEvent>(2);
  sparse[1] = eventOf('e9', 'system', {});
  assert.doesNotThrow(() => ToolCallPairs.of(sparse));
});

test('SubagentEventBridge：超过上限丢最旧并计数', () => {
  const bridge = new SubagentEventBridge();
  for (let index = 0; index < SubagentEventBridge.MAX_EVENTS + 2; index += 1) {
    bridge.emit(eventOf(`e${index}`, 'system', { index }));
  }
  assert.equal(bridge.size(), SubagentEventBridge.MAX_EVENTS);
  assert.equal(bridge.droppedCount(), 2);
  assert.equal(bridge.events().at(-1)?.id, `e${SubagentEventBridge.MAX_EVENTS + 1}`);
});

test('StepAuthorizationGate：台账缺失/非 allow 恒放行；签发失败/消费拒绝/消费抛错都是拒绝码', () => {
  const call = { id: 'call-1', name: 'read_file', arguments: {} };
  const gate = new StepAuthorizationGate(undefined);
  assert.deepEqual(gate.authorize(call, 'd', 'allow', 'h'), {});
  assert.deepEqual(gate.authorize(call, 'd', 'deny', 'h'), {});

  const issuing = { issue: () => ({ authorizationId: 'a1' }), consume: () => ({ ok: true }) };
  const ok = new StepAuthorizationGate(issuing as unknown as AuthorizationLedger);
  assert.equal(ok.authorize(call, 'd', 'allow', 'h').token?.authorizationId, 'a1');

  const issueFail = {
    issue: () => {
      throw new Error('写失败');
    },
    consume: () => ({ ok: true }),
  };
  assert.equal(
    new StepAuthorizationGate(issueFail as unknown as AuthorizationLedger).authorize(call, 'd', 'allow', 'h').denialCode,
    'LEDGER_WRITE_FAILED',
  );

  const consumeDenied = { issue: () => ({ authorizationId: 'a1' }), consume: () => ({ ok: false }) };
  assert.equal(
    new StepAuthorizationGate(consumeDenied as unknown as AuthorizationLedger).authorize(call, 'd', 'allow', 'h').denialCode,
    'UNKNOWN',
  );

  const consumeThrows = {
    issue: () => ({ authorizationId: 'a1' }),
    consume: () => {
      throw new Error('消费失败');
    },
  };
  assert.equal(
    new StepAuthorizationGate(consumeThrows as unknown as AuthorizationLedger).authorize(call, 'd', 'allow', 'h').denialCode,
    'LEDGER_WRITE_FAILED',
  );

  // R4/p11-2：历史 seenIds 撞车（重复签发）必须与「写失败」分开归因。
  const duplicateIssue = {
    issue: () => {
      throw new AuthorizationLedgerError('duplicate authorization: auth:dec:call-1');
    },
    consume: () => ({ ok: true }),
  };
  assert.equal(
    new StepAuthorizationGate(duplicateIssue as unknown as AuthorizationLedger).authorize(call, 'd', 'allow', 'h').denialCode,
    'DUPLICATE_AUTHORIZATION',
  );
});

test('VariableChannelTool：缺 key / 缺键 / 字符串值 / 对象值', async () => {
  const tool = new VariableChannelTool({ text: 'hello', nested: { a: 1 } });
  const context = { sessionId: SESSION } as never;
  assert.equal(tool.handle({ id: 'c1', name: 'get_variable', arguments: {} }, context).ok, false);
  assert.equal(tool.handle({ id: 'c2', name: 'get_variable', arguments: { key: 'missing' } }, context).ok, false);
  assert.equal(tool.handle({ id: 'c3', name: 'get_variable', arguments: { key: 'text' } }, context).output, 'hello');
  assert.equal(tool.handle({ id: 'c4', name: 'get_variable', arguments: { key: 'nested' } }, context).output, '{"a":1}');

  const port = tool.asPort();
  assert.equal(port.name, 'get_variable');
  assert.equal(port.list().length, 1);
  assert.equal((await port.execute({ id: 'c5', name: 'get_variable', arguments: { key: 'text' } }, context)).output, 'hello');
});

test('SubagentTree：单父上限 FIFO；callId 映射上限淘汰最旧；未登记查询为空', () => {
  const tree = new SubagentTree(2);
  tree.link('p', 'c1', 'call-1');
  tree.link('p', 'c2');
  tree.link('p', 'c3');
  assert.deepEqual(tree.childrenOf('p'), ['c2', 'c3']);
  assert.equal(tree.childOfCall('call-1'), 'c1');
  assert.deepEqual(tree.childrenOf('missing'), []);
  assert.equal(tree.childOfCall('missing'), undefined);

  const wide = new SubagentTree();
  for (let index = 0; index < SubagentTree.MAX_CALL_LINKS + 1; index += 1) {
    wide.link('p2', `c${index}`, `call-${index}`);
  }
  assert.equal(wide.childOfCall('call-0'), undefined);
  assert.equal(wide.childOfCall(`call-${SubagentTree.MAX_CALL_LINKS}`), `c${SubagentTree.MAX_CALL_LINKS}`);
});

test('ToolSubset：list/listDirect 白名单裁剪；执行侧未授权 fail-closed', async () => {
  const inner: ToolPort = {
    name: 'inner',
    list: () => [
      { name: 'read_file', description: '', parameters: { type: 'object', properties: {} } },
      { name: 'write_file', description: '', parameters: { type: 'object', properties: {} } },
    ],
    listDirect: () => [{ name: 'read_file', description: '', parameters: { type: 'object', properties: {} } }],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'inner' }),
  };
  const subset = new ToolSubset(inner, new Set(['read_file']));
  assert.deepEqual(subset.list().map((definition) => definition.name), ['read_file']);
  assert.deepEqual(subset.listDirect().map((definition) => definition.name), ['read_file']);
  assert.deepEqual(subset.allowedNames(), ['read_file']);
  const denied = await subset.execute({ id: 'c1', name: 'write_file', arguments: {} }, { sessionId: SESSION } as never);
  assert.equal(denied.ok, false);
  const allowed = await subset.execute({ id: 'c2', name: 'read_file', arguments: {} }, { sessionId: SESSION } as never);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.output, 'inner');

  const legacy = new ToolSubset(
    { name: 'legacy', list: () => [{ name: 'read_file', description: '', parameters: { type: 'object', properties: {} } }], execute: inner.execute },
    new Set(['read_file']),
  );
  assert.equal(legacy.listDirect().length, 1);
});
