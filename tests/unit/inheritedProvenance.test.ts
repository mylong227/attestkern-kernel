/**
 * 委托边继承标记判据（M105）：`inherited-untrusted` 第四能力维度——跨代理 provenance
 * 保持（arXiv 2610.05640：信任标签随交接保持而非逐代理重置）。信任判定封装在策略内
 * （off / 无不可信能力零操作）；声明式规则表第四来源可构造继承污点 step-up 墙；执行器
 * 委托放行路径即打标。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CapabilityLedger } from '../../src/kernel/security/capabilityLedger.ts';
import { CapFlowPolicy } from '../../src/kernel/security/capflowPolicy.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const stubTools = (): { name: string; list: () => unknown[]; execute: (c: { id: string; name: string }) => Promise<{ callId: string; ok: boolean; output: string }> } => ({
  name: 'm105-stub',
  list: () => [{ name: 'subagent', description: 'delegate', parameters: { type: 'object', properties: {} } }],
  execute: async (c) => ({ callId: c.id, ok: true, output: `ok:${c.name}` }),
});

test('m105-inherited-provenance: 委托边 stamp——有不可信能力 ⇒ inherited-untrusted 入集合（幂等）', () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const policy = new CapFlowPolicy('enforce', undefined, ledger);
  policy.observeInherited();
  assert.ok(ledger.caps().includes('inherited-untrusted'), '继承标记入集合');
  policy.observeInherited();
  assert.equal(ledger.caps().filter((cap) => cap === 'inherited-untrusted').length, 1, '幂等（集合语义）');
});

test('m105-inherited-provenance: 无不可信能力 ⇒ 零感染（干净委托不打标）', () => {
  // 空台账 = 会话未携带任何不可信能力（只跑过 local 语义工具/还没跑工具——映射见
  // CapabilityLedger.capsOfTier：file/memory 也授 untrusted-content，不能当干净样本）。
  const ledger = new CapabilityLedger();
  const policy = new CapFlowPolicy('enforce', undefined, ledger);
  policy.observeInherited();
  assert.equal(ledger.caps().includes('inherited-untrusted'), false, '干净委托不感染');
});

test('m105-inherited-provenance: off 档零操作', () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const policy = new CapFlowPolicy('off', undefined, ledger);
  policy.observeInherited();
  assert.equal(ledger.caps().includes('inherited-untrusted'), false, 'off 零行为');
});

test('m105-inherited-provenance: 声明式规则第四来源——inherited-untrusted step-up 墙命中 + 干净会话不命中', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-inherited-'));
  const policyPath = join(dir, 'capflow-policy.json');
  await writeFile(
    policyPath,
    JSON.stringify({
      version: 1,
      rules: [{ source: 'inherited-untrusted', sinks: ['outbound'], action: 'require-approval' }],
      defaultAction: 'allow',
    }),
  );
  const ledger = new CapabilityLedger();
  ledger.observeInherited();
  const policy = new CapFlowPolicy('enforce', policyPath, ledger);
  const decision = policy.assess({ name: 'outbound' });
  assert.equal(decision.requireApproval, true, '继承污点下外发走确认门（M99 fail-closed：无审批人即拒）');
  assert.equal(decision.blocked, false);
  assert.equal(decision.source, 'inherited-untrusted');
  const clean = new CapFlowPolicy('enforce', policyPath, new CapabilityLedger());
  assert.equal(clean.assess({ name: 'outbound' }).blocked, false, '无继承标记不命中（defaultAction allow）');
});

test('m105-inherited-provenance: 执行器委托边 stamp 端到端——CFI 放行路径即打标', async () => {
  const ledger = new CapabilityLedger();
  ledger.observe('web_fetch');
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-m105');
  recorder.toolCall('call-web', 'web_fetch', { url: 'https://x.test' });
  recorder.toolResult('call-web', true, '外部网页正文内容');
  const deps = {
    model: { name: 'm105-stub', generate: async () => ({ text: '', toolCalls: [], finishReason: 'stop', usageTokens: 1 }) },
    tools: stubTools(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    events: new SilentEventPort(),
    recorder,
    capflow: new CapFlowPolicy('enforce', undefined, ledger),
    // ToolGatePort 契约：gate 返回 undefined = 放行（review-r16 P3-5：stub 与真实门禁
    // 契约对齐——返回对象会被当 denial）。
    gate: { gate: async () => undefined },
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{ id: 'call-sub', name: 'subagent', arguments: { task: '总结本次网页并给出下一步' } }],
    { sessionId: 'sess-m105', workspaceRoot: process.cwd() },
  );
  assert.ok(ledger.caps().includes('inherited-untrusted'), '委托在 CapFlow 层放行即打标');
});
