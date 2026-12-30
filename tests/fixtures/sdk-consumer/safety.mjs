import assert from 'node:assert/strict';
import {
  AttestError, AttestKernel, AutoApproval, ConfigFactory, ErrorCode, MemoryStorage,
  MockModel, PassthroughSandbox, PolicySandbox, RuleApproval, SilentEventPort,
} from '@attestkern/kernel';

const workspaceRoot = process.cwd();
assert.throws(
  () => ConfigFactory.build({
    workspaceRoot,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
  }),
  (error) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR,
);

const command = 'echo sdk-probe';
const probeApproval = (decision) => new RuleApproval({
  rules: [{ toolName: 'shell', commandGlob: command, decision }],
});

const runProbe = async (policy) => {
  const call = { id: 'sdk-call', name: 'shell', arguments: { command } };
  let requested = false;
  const model = {
    name: 'scripted',
    generate: async () => {
      if (requested) return { text: '完成' };
      requested = true;
      return { toolCalls: [call] };
    },
  };
  // 使用真实的工具名走审批和沙箱，只记录调用，不启动命令进程。
  const executed = [];
  const tools = {
    name: 'probe',
    list: () => [{ name: call.name, description: '记录调用', parameters: { type: 'object' } }],
    execute: async ({ id }) => {
      executed.push(id);
      return { callId: id, ok: true, output: 'recorded' };
    },
  };
  const storage = new MemoryStorage();
  const kernel = await AttestKernel.create({
    workspaceRoot,
    model,
    storage,
    ...policy,
    config: { tools, events: new SilentEventPort() },
    maxSteps: 3,
    receipts: false,
    telemetry: false,
  });
  try {
    const { sessionId, finalText } = await kernel.runTask('执行一次工具调用并汇报结果');
    assert.equal(finalText, '完成');
    const events = await storage.load(sessionId);
    const pair = events.filter(({ type }) => type === 'tool_call' || type === 'tool_result');
    assert.deepEqual(pair.map(({ type, payload }) => [type, payload.callId]), [
      ['tool_call', call.id],
      ['tool_result', call.id],
    ]);
    const result = pair[1].payload;
    assert.equal(result.ok, executed.length === 1);
    if (result.ok) {
      assert.equal(executed[0], call.id);
      assert.equal(result.output, 'recorded');
    } else {
      assert.ok(result.error);
    }
    return executed.length;
  } finally {
    await kernel.close();
  }
};

// 仅在记录调用的测试宿主提供隔离证据，确保审批和策略拒绝不会被缺证据的拒绝掩盖。
const isolatedProbe = (allowCommands = true) => {
  const policy = new PolicySandbox({ workspaceRoot, allowCommands });
  const minimumIsolation = { trust: 'unknown', policyVersion: 'sdk-probe-v1', required: [] };
  return {
    minimumIsolation,
    sandbox: {
      name: 'sdk-probe',
      check: (action) => policy.check(action),
      wrapCommand: () => assert.fail('记录调用的探针不得启动进程'),
      isolationEvidence: () => ({
        workspaceRoot, platform: process.platform, backend: 'sdk-probe',
        policyVersion: minimumIsolation.policyVersion, expiresAtMs: Number.MAX_SAFE_INTEGER,
        axes: {
          'restricted-read': 'proven', 'workspace-write-only': 'proven',
          'blocked-egress': 'proven', 'constrained-descendants': 'proven',
        },
      }),
    },
  };
};
const defaultDeny = await runProbe(isolatedProbe());
const unanswered = await runProbe({
  approvals: probeApproval('ask'),
  ...isolatedProbe(),
});
const sandboxDeny = await runProbe({
  approvals: probeApproval('allow'),
  ...isolatedProbe(false),
});
const unproven = await runProbe({
  approvals: probeApproval('allow'),
  sandbox: new PolicySandbox({ workspaceRoot }),
});
assert.equal(unproven, 0, '策略放行不能替代隔离证据');
const allowed = await runProbe({ approvals: probeApproval('allow'), ...isolatedProbe() });
process.stdout.write(JSON.stringify({ defaultDeny, unanswered, sandboxDeny, allowed }));
