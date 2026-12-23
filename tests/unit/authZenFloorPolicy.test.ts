import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AuthZenDecisionPort } from '../../src/contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../src/contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenRequest } from '../../src/contracts/ports/security/authzen/authZenRequest.ts';
import { AuthZenFactsProjector } from '../../src/kernel/adapters/policy/authZenFactsProjector.ts';
import { AuthZenFloorPolicy } from '../../src/kernel/adapters/policy/authZenFloorPolicy.ts';
import { AuthZenRequestGuard } from '../../src/kernel/adapters/policy/authZenRequestGuard.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import { AuthZenToolRequestBuilder } from '../../src/kernel/core/authZenToolRequestBuilder.ts';

const request = (overrides: Partial<AuthZenRequest> = {}): AuthZenRequest => {
  return {
    subject: { id: 'user-1', roles: ['operator'], tenant: 'acme' },
    action: { name: 'tool:invoke', attributes: { tool: 'shell' } },
    resource: { type: 'tool', id: 'shell' },
    context: { requestId: 'req-1', timestamp: '2026-12-16T10:00:00Z' },
    ...overrides,
  };
};

const response = (
  decision: AuthZenDecisionResponse['decision'],
  status: AuthZenDecisionResponse['status'],
  policyVersion = 'v1',
): AuthZenDecisionResponse => {
  return {
    decision,
    status,
    reasons: [`${decision}/${status}`],
    policyVersion,
    policyHash: 'a'.repeat(64),
  };
};

const pdp = (value: AuthZenDecisionResponse): AuthZenDecisionPort => {
  return { evaluate: () => value };
};

const PIN = 'a'.repeat(64);
const pinned = { expectedPolicyHash: PIN } as const;

test('策略事实保留租户并区分未提供的时间和属性', () => {
  const facts = AuthZenFactsProjector.project(request({ context: { requestId: 'bare' } }));
  assert.equal(facts['subject.tenant'], 'acme');
  assert.equal(facts['action.attr.tool'], 'shell');
  assert.equal(facts['context.timestamp'], '');
  assert.equal(Object.hasOwn(facts, 'resource.attr'), false);
});

test('AuthZEN 工具请求只暴露目标与动作属性，执行模式阻断外部拒绝，影子模式保留审批路径', async () => {
  const call = { id: 'c', name: 'write_file', arguments: { path: 'a.ts', content: 'private text' } } as const;
  const projected = AuthZenToolRequestBuilder.build(call, 's1', 0);
  assert.deepEqual(projected.action.attributes, { mutating: true, irreversible: true });
  assert.equal(projected.context.timestamp, '1970-01-01T00:00:00.000Z');
  assert.equal(projected.resource.id, 'a.ts');
  assert.equal(JSON.stringify(projected).includes('private text'), false);
  const approvals = new AutoApproval();
  const sandbox = new PassthroughSandbox();
  const config = {
    workspaceRoot: process.cwd(), maxSteps: 1, model: new MockModel(), storage: new MemoryStorage(),
    approvals, sandbox, riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  };
  const policy = { decisionPort: pdp(response('deny', 'matched')), ...pinned };
  const enforced = ConfigFactory.build({ ...config, authZenPolicy: policy });
  const gate = new ToolGate({ approvals, sandbox, authZenPolicy: enforced.authZenEvaluator });
  assert.match((await gate.gate(call, 's1'))?.error ?? '', /AuthZEN 策略拒绝.*v1#aaaaaaaaaaaa/);
  const shadow = ConfigFactory.build({
    ...config, authZenPolicy: { ...policy, mode: 'evaluate-only', name: 'shadow', onExternalError: 'ask' },
  });
  const observe = new ToolGate({ approvals, sandbox, authZenPolicy: shadow.authZenEvaluator });
  assert.equal(await observe.gate(call, 's1'), undefined);
  const ask = new AuthZenFloorPolicy(pdp({ ...response('ask', 'matched'), reasons: [] }));
  const approval = new ToolGate({ approvals, sandbox, authZenPolicy: ask });
  assert.match((await approval.gate(call, 's1'))?.error ?? '', /要求人工审批.*无理由/);
  for (const error of [new Error('fault'), 'fault']) {
    const denied = new ToolGate({ approvals, sandbox, authZenPolicy: { decide: () => Promise.reject(error) } });
    assert.match((await denied.gate(call, 's1'))?.error ?? '', /策略评估异常/);
  }
});

test('AuthZEN 拒绝损坏的响应，缺少外部策略时只保留内置决定', async () => {
  const floor = pdp(response('permit', 'matched'));
  for (const invalid of [null, { decision: 'bad' }, { status: 'bad' }, { policyVersion: 1 },
    { policyVersion: ' ' }, { policyHash: null }, { policyHash: 'x' }, { reasons: null },
    { status: 'error', decision: 'permit' }, { policyHash: 'b'.repeat(64) },
    { status: 'not-applicable', decision: 'ask' }]) {
    const raw = invalid === null ? null : { ...response('permit', 'matched'), ...invalid };
    const verdict = await new AuthZenFloorPolicy(floor, pdp(raw as never), pinned).decide(request());
    assert.equal(verdict.effective, 'deny');
    assert.equal(verdict.external?.status, 'error');
  }
  for (const decision of ['deny', 'permit', 'ask'] as const) {
    const local = pdp(response(decision, 'matched'));
    for (const mode of ['evaluate-only', 'enforce'] as const) {
      const verdict = await new AuthZenFloorPolicy(local, undefined, { mode }).decide(request());
      assert.equal(verdict.effective, decision);
      assert.equal(verdict.divergence, false);
    }
  }
  assert.equal((await new AuthZenFloorPolicy(floor, undefined, null as never).decide(request())).effective, 'deny');
  assert.equal(AuthZenRequestGuard.inspect(null as never).length, 6);
});

test('P1-E floor 组合器：floor permit + 外部 permit 才 permit，且保留版本摘要', async () => {
  const combiner = new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('permit', 'matched', 'ext-2')),
    pinned,
  );
  const verdict = await combiner.decide(request());
  assert.equal(verdict.effective, 'permit');
  assert.equal(verdict.divergence, false);
  assert.equal(verdict.external?.policyVersion, 'ext-2');
  assert.equal(verdict.floor.decision, 'permit');
  assert.equal(verdict.mode, 'enforce');
});

test('P1-E floor 不可被放宽：floor deny/ask 时外部 permit 不得放行', async () => {
  const external = pdp(response('permit', 'matched'));
  const deny = await new AuthZenFloorPolicy(pdp(response('deny', 'matched')), external, pinned).decide(request());
  assert.equal(deny.effective, 'deny');
  assert.equal(deny.externalWouldBe, 'permit');
  assert.equal(deny.divergence, true);
  const ask = await new AuthZenFloorPolicy(pdp(response('ask', 'matched')), external, pinned).decide(request());
  assert.equal(ask.effective, 'ask');
  const askPlusDeny = await new AuthZenFloorPolicy(
    pdp(response('ask', 'matched')),
    pdp(response('deny', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(askPlusDeny.effective, 'deny');
});

test('P1-E floor 收紧外部：floor permit 时外部 deny/ask 生效', async () => {
  const deny = await new AuthZenFloorPolicy(
    pdp(response('permit', 'not-applicable')),
    pdp(response('deny', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(deny.effective, 'deny');
  const ask = await new AuthZenFloorPolicy(
    pdp(response('permit', 'not-applicable')),
    pdp(response('ask', 'matched')),
    pinned,
  ).decide(request());
  assert.equal(ask.effective, 'ask');
});

test('P1-E 外部评估出错一律 fail-closed（异常 / 错误态 / 形状非法 / 错误 permit 均拒绝）', async () => {
  const throwing: AuthZenDecisionPort = {
    evaluate: () => {
      throw new Error('pdp down');
    },
  };
  const base = new AuthZenFloorPolicy(pdp(response('permit', 'matched')), throwing, pinned);
  const thrown = await base.decide(request());
  assert.equal(thrown.effective, 'deny');
  assert.equal(thrown.external?.status, 'error');
  assert.match(thrown.external?.reasons.join(' ') ?? '', /pdp down/);
  const errorState = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('deny', 'error')),
    pinned,
  ).decide(request());
  assert.equal(errorState.effective, 'deny');
  const badShape = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp({ ...response('permit', 'matched'), policyHash: 'BAD' }),
    pinned,
  ).decide(request());
  assert.equal(badShape.effective, 'deny');
  const onAsk = await new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    throwing,
    { onExternalError: 'ask', expectedPolicyHash: PIN },
  ).decide(request());
  assert.equal(onAsk.effective, 'ask');
});

test('P1-E 属性缺失专项：四元组不完整直接 deny，且不触碰任何 PDP', async () => {
  let called = 0;
  const counted: AuthZenDecisionPort = {
    evaluate: () => {
      called += 1;
      return response('permit', 'matched');
    },
  };
  const verdict = await new AuthZenFloorPolicy(counted, counted, pinned).decide(
    request({ context: { timestamp: 'not-a-date' } }),
  );
  assert.equal(verdict.effective, 'deny');
  assert.equal(called, 0);
  assert.equal(AuthZenRequestGuard.inspect(request()).length, 0);
});

test('P1-E evaluate-only 影子模式：记录分歧但不改变生效决定', async () => {
  const combiner = new AuthZenFloorPolicy(
    pdp(response('permit', 'matched')),
    pdp(response('deny', 'matched', 'strict-7')),
    { mode: 'evaluate-only', expectedPolicyHash: PIN },
  );
  const verdict = await combiner.decide(request());
  assert.equal(verdict.effective, 'permit', '影子模式不得收紧');
  assert.equal(verdict.externalWouldBe, 'deny');
  assert.equal(verdict.divergence, true);
  assert.equal(verdict.external?.policyVersion, 'strict-7');
});

test('P1-E 事实投影：四组属性带前缀互不覆盖', () => {
  const facts = AuthZenFactsProjector.project(
    request({
      subject: { id: 's', roles: ['r'], attributes: { level: '3' } },
      action: { name: 'a', attributes: { level: '1' } },
      resource: { type: 't', id: 'r', attributes: { level: '2' } },
      context: { timestamp: '2026-12-16T00:00:00Z', attributes: { level: '4' } },
    }),
  );
  assert.deepEqual(
    [facts['subject.attr.level'], facts['action.attr.level'], facts['resource.attr.level'], facts['context.attr.level']],
    ['3', '1', '2', '4'],
  );
});

test('外部策略配置缺项不能回落到允许，空白作用域不能回落到全局', () => {
  const config = {
    workspaceRoot: process.cwd(), maxSteps: 1, model: new MockModel(), storage: new MemoryStorage(),
    approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  };
  const decisionPort = pdp(response('deny', 'matched'));
  for (const policy of [null, pinned, { decisionPort }, { decisionPort, expectedPolicyHash: 'short' }]) {
    assert.throws(() => ConfigFactory.build({ ...config, authZenPolicy: policy as never }), /authZenPolicy/);
  }
  assert.throws(() => ConfigFactory.build({ ...config, longTermMemoryScope: ' ' }), /longTermMemoryScope/);
  assert.equal(ConfigFactory.build({ ...config, longTermMemoryScope: ' a ' }).longTermMemoryScope, 'a');
});

test('策略请求去除命令、代码和 URL 中的私密内容，同时保留多个操作目标', () => {
  const project = (name: string, args: Record<string, unknown>) =>
    AuthZenToolRequestBuilder.build({ id: 'c', name, arguments: args }, 's', 0);
  for (const name of ['shell', 'run_code', 'custom']) {
    const result = project(name, { code: 'secret', command: 'secret', path: 'secret' });
    assert.doesNotMatch(JSON.stringify(result), /secret/);
    assert.equal(result.resource.id, name);
  }
  const net = project('web_fetch', { url: 'https://example.org/path?query=secret' });
  assert.equal(project('write_file', {}).resource.id, 'write_file');
  assert.equal(project('workflow_memory', {}).resource.id, '.attestkern/workflows.jsonl');
  assert.doesNotMatch(JSON.stringify(project('apply_patch', { command: 'secret', patch: 'invalid' })), /secret/);
  const moved = project('memory', { command: 'rename', old_path: 'a', new_path: 'b' });
  assert.deepEqual(moved.resource.attributes?.['targets'], ['a', 'b']);
  assert.equal(net.resource.id, 'https://example.org');
  assert.doesNotMatch(JSON.stringify(net), /secret/);
  const patch = ['--- a/one.txt', '+++ b/one.txt', '@@ -1 +1 @@', '-a', '+b',
    '--- a/two.txt', '+++ b/two.txt', '@@ -1 +1 @@', '-c', '+secret', ''].join('\n');
  const targets = project('apply_patch', { patch });
  assert.deepEqual(targets.resource.attributes?.['targets'], ['one.txt', 'two.txt']);
  assert.doesNotMatch(JSON.stringify(targets), /secret/);
});
