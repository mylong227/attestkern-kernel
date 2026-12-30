import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { CapFlowPort } from '../../src/contracts/ports/security/capflow/capFlowPort.ts';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

const sessionId = 'workflow-parent';
const inputs = (): StepRunnerDeps => ({
  sessionId, recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId),
  model: new MockModel(), sandbox: new PassthroughSandbox(), repoMapContext: new RepoMapContextEngine(),
  approvals: { name: 'deny', decide: async () => 'deny' },
  tools: { name: 'workflow', list: () => [], execute: async () => assert.fail('unexpected delegation') },
});

test('请求强制记录但未提供审计写入端口时，不允许创建工具执行器', () => {
  assert.throws(() => LegacyStepBindings.tools({ ...inputs(), auditRecords: true }), { code: ErrorCode.NOT_CONFIGURED });
});

test.each(['approval', 'inheritance'])('工作流委派未放行时精确配对一次失败结果 %s', async mode => {
  const deps = inputs();
  const calls: string[] = [];
  const capflow: CapFlowPort = {
    assess: () => ({ blocked: false, requireApproval: mode === 'approval' }),
    observe: () => assert.fail('unapproved workflow executed'),
    assessInstructionChannel: ({ task }) => {
      calls.push(task);
      return { blocked: false };
    },
    observeInherited: () => {
      throw new AttestError(ErrorCode.NOT_READY, 'workflow inheritance unavailable');
    },
  };
  const executor = LegacyStepBindings.tools({
    ...deps, capflow, approvalSuspend: false,
    approvals: { name: 'deny', decide: async request => { calls.push(request.toolName); return 'deny'; } },
  });
  const call = { name: TOOL_NAMES.runWorkflow, id: 'dispatch', arguments: {
    spec: { steps: [{ id: 'first', prompt: 'inspect' }, { id: 'second', prompt: 'write' }] },
  } };
  await executor.run([call], { sessionId, workspaceRoot: process.cwd() });
  assert.deepEqual(calls, mode === 'approval' ? [call.name] : ['inspect', 'write']);
  const records = deps.recorder.allEvents().filter(event => ['tool_call', 'tool_result'].includes(event.type));
  assert.deepEqual(records.map(event => event.type), ['tool_call', 'tool_result']);
  const result = records[1]?.payload as { callId: string; ok: boolean; error: string };
  assert.equal(result.callId, call.id);
  assert.equal(result.ok, false);
  if (mode === 'inheritance') assert.match(result.error, /workflow inheritance unavailable/);
});
