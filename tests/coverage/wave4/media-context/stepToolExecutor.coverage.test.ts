/**
 * 覆盖补测：`src/kernel/core/stepToolExecutor.ts`（单步工具执行编排）。
 *
 * 既有用例覆盖门禁异常与取消边界；本文件补齐全链路分支：参数解析失败 / 修复标记、
 * 委托 scope、单次授权拒绝、能力数据流拒绝与回授、来源追踪（enforce/shadow）、CTA（enforce/shadow）、
 * 资源域闸失败三类、pre/post 钩子异常、回滚墓碑、native 接管与回退、失败自纠建议、
 * 批级产出上限、毒工具提示、目标提取。
 *
 * 全部端口均为内存替身；不启动子进程、不读写真实工作区文件。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EffectJournal } from '../../../../src/kernel/adapters/storage/effectJournal.ts';

import type { StepToolExecutor } from '../../../../src/kernel/core/stepToolExecutor.ts';
import { LegacyStepBindings } from '../../../../src/kernel/composition/legacyStepBindings.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { CancelledError } from '../../../../src/foundation/cancelledError.ts';
import { LockError } from '../../../../src/foundation/concurrency/lockError.ts';
import { AuditRecorderFactory } from '../../../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import { taintEvaluator, ctaAttestationBuilder, delegationChain, conformalSnapshotId } from '../../../fixtures/corePorts4d6.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { StepRunnerDeps } from '../../../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { DelegationToken } from '../../../../src/contracts/ports/runtime/delegation/delegationToken.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolGatePort } from '../../../../src/contracts/ports/runtime/toolGatePort.ts';
import type { ToolResourceGatePort } from '../../../../src/contracts/ports/runtime/toolResourceGatePort.ts';
import type { ToolHookRunnerPort } from '../../../../src/contracts/ports/tool/toolHookRunnerPort.ts';
import type { NativeToolRunner } from '../../../../src/kernel/native/nativeBackend.ts';
import type { PathSuggestionPort } from '../../../../src/contracts/ports/tool/pathSuggestionPort.ts';
import type { CapFlowPort } from '../../../../src/contracts/ports/security/capflow/capFlowPort.ts';
import type { AuthorizationLedger } from '../../../../src/kernel/receipts/authorizationLedger.ts';
import type { SupervisorPort } from '../../../../src/contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { CalibrationFeed } from '../../../../src/contracts/ports/security/calibrationFeed.ts';

type ToolOutcome = ToolResult | Error;

/** 内存工具端口：按调用 id 返回预设结果或抛错。 */
class FakeTools implements ToolPort {
  public readonly name = 'fake-tools';
  public readonly started: string[] = [];
  public readonly outcomes = new Map<string, ToolOutcome>();
  public onContext: ((context: ToolContext) => void) | undefined;

  public list(): readonly never[] {
    return [];
  }

  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    this.started.push(call.id);
    this.onContext?.(context);
    const outcome = this.outcomes.get(call.id);
    if (outcome instanceof Error) throw outcome;
    return outcome ?? { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 门禁替身：放行 / 拒绝 / 抛错三态。 */
class FakeGate {
  public denial: ToolResult | undefined;
  public failure: Error | undefined;
  public observerUnbound = 0;

  public async gate(): Promise<ToolResult | undefined> {
    if (this.failure !== undefined) throw this.failure;
    return this.denial;
  }

  public setApprovalObserver(): () => void {
    return () => {
      this.observerUnbound += 1;
    };
  }
}

/** 资源域闸替身。 */
class FakeResourceGate {
  public failure: Error | undefined;

  public async acquire(): Promise<() => void> {
    if (this.failure !== undefined) throw this.failure;
    return () => undefined;
  }
}

/** 钩子替身：记录目标并可按需抛错。 */
class FakeHooks {
  public readonly targets: string[] = [];
  public preFailure: Error | undefined;
  public postFailure: Error | undefined;

  public async pre(context: { readonly target: string }): Promise<void> {
    this.targets.push(context.target);
    if (this.preFailure !== undefined) throw this.preFailure;
  }

  public async post(): Promise<void> {
    if (this.postFailure !== undefined) throw this.postFailure;
  }
}

/** 原生后端替身。 */
class FakeNative {
  public supportsResult = true;
  public syncFailure: Error | undefined;
  public runFailure: Error | undefined;
  public result: ToolResult | undefined;

  public supports(): boolean {
    return this.supportsResult;
  }

  public syncWorkspaceRoot(): void {
    if (this.syncFailure !== undefined) throw this.syncFailure;
  }

  public runTool(_call: ToolCall): ToolResult | undefined {
    if (this.runFailure !== undefined) throw this.runFailure;
    return this.result;
  }
}

/** 失败自纠建议替身：按调用顺序返回预设文案。 */
class FakeAdvisor {
  public readonly calls: { kind: 'file' | 'dir'; path: string }[] = [];
  public readonly outputs: string[] = [];
  public passthrough = false;

  public annotate(error: string, _root: string, path: string, kind: 'file' | 'dir'): string {
    this.calls.push({ kind, path });
    if (this.passthrough) return error;
    return this.outputs.shift() ?? `${error}（候选：${path}）`;
  }
}

/** 监督 / 校准 / CapFlow 观测替身。 */
class FakeObservers {
  public readonly supervisorReports: { tool: string; outcome: string }[] = [];
  public readonly calibration: { id: string; outcome: number }[] = [];
  public readonly observedTools: string[] = [];
  public assessDecision: { readonly blocked: boolean; readonly detail?: string } = { blocked: false };
  public assessFailure: Error | undefined;
}

/** 单次授权台账替身：签发成功、消费失败。 */
class FakeAuthLedger {
  public consumeOk = true;
  public issued = 0;

  public issue(input: { readonly policySnapshotHash: string }) {
    this.issued++;
    return {
      authorizationId: 'auth-1',
      decisionId: 'dec:1',
      requestDigest: 'digest',
      policySnapshotHash: input.policySnapshotHash,
      issuedAt: '2026-12-06T00:00:00.000Z',
      validUntil: '2026-12-06T00:00:01.000Z',
    };
  }

  public consume(): { readonly ok: boolean; readonly code?: string } {
    return this.consumeOk ? { ok: true } : { ok: false, code: 'ALREADY_USED' };
  }
}

/** 组装执行器与可观测替身。 */
class Fixture {
  public readonly recorder: SessionRecorder;
  public readonly tools = new FakeTools();
  public readonly gate = new FakeGate();
  public readonly resourceGate = new FakeResourceGate();
  public readonly hooks = new FakeHooks();
  public readonly observers = new FakeObservers();
  public readonly executor: StepToolExecutor;
  public readonly sessionId: string;

  public constructor(options: {
    readonly sessionId: string;
    readonly native?: FakeNative | undefined;
    readonly effectJournal?: EffectJournal;
    readonly advisor?: FakeAdvisor | undefined;
    readonly capflow?: FakeCapflow | undefined;
    readonly auth?: FakeAuthLedger | undefined;
    readonly policySnapshotHash?: string;
    readonly ctaMode?: 'off' | 'shadow' | 'enforce' | undefined;
    readonly auditRecords?: boolean | undefined;
    readonly stepUp?: { authorize: () => Promise<never> } | undefined;
    readonly realGate?: boolean | undefined;
    readonly realResourceGate?: boolean | undefined;
    readonly inheritedTask?: string | undefined;
    readonly ctaSigner?: { readonly runtimeId: () => string; readonly sign: (payload: string) => string } | undefined;
  }) {
    this.sessionId = options.sessionId;
    this.recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), options.sessionId);
    const deps = {
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      // 阶段4-d-5：SEC-03 等 env 旋钮走注入快照（core 不再缺省读进程 env）。
      flags: runtimePolicyResolver.resolve(process.env),
      recorder: this.recorder,
      tools: this.tools,
      ...(options.realGate === true ? {} : { gate: this.gate as unknown as ToolGatePort }),
      ...(options.realResourceGate === true
        ? {}
        : { toolResourceGate: this.resourceGate as unknown as ToolResourceGatePort }),
      hooks: this.hooks as unknown as ToolHookRunnerPort,
      supervisor: {
        report: (tool: string, outcome: string) => {
          this.observers.supervisorReports.push({ tool, outcome });
        },
      } as unknown as SupervisorPort,
      calibration: {
        observeCall: (call: ToolCall, outcome: number) => {
          this.observers.calibration.push({ id: call.id, outcome });
        },
      } as unknown as CalibrationFeed,
      capflow: options.capflow as unknown as CapFlowPort | undefined,
      native: options.native as unknown as NativeToolRunner | undefined,
      effectJournal: options.effectJournal,
      failureAdvisor: options.advisor as unknown as PathSuggestionPort | undefined,
      ...(options.ctaMode === undefined ? {} : { ctaMode: options.ctaMode }),
      ...(options.auditRecords === undefined ? {} : { auditRecords: options.auditRecords }),
      auditRecorderFactory: new AuditRecorderFactory(),
      taintEvaluator,
      ctaAttestationBuilder,
      delegationChain,
      conformalSnapshotId,
      ...(options.auth === undefined ? {} : { authorizationLedger: options.auth as unknown as AuthorizationLedger }),
      ...(options.policySnapshotHash && { policySnapshotHash: options.policySnapshotHash }),
      ...(options.stepUp === undefined ? {} : { ctaStepUp: options.stepUp }),
      ...(options.inheritedTask === undefined ? {} : { capflowInheritedTask: options.inheritedTask }),
      ...(options.ctaSigner === undefined ? {} : { ctaSigner: options.ctaSigner }),
    } as unknown as StepRunnerDeps;
    this.executor = LegacyStepBindings.tools(deps);
  }

  public context(overrides: Partial<ToolContext> = {}): ToolContext {
    return { sessionId: this.sessionId, workspaceRoot: process.cwd(), ...overrides };
  }

  public call(id: string, name: string, args: Record<string, unknown> = {}): ToolCall {
    return { id, name, arguments: args };
  }

  public resultPayload(callId: string): { ok?: boolean; error?: string } | undefined {
    const event = this.recorder
      .allEvents()
      .find((entry) => entry.type === 'tool_result' && (entry.payload as { callId?: string }).callId === callId);
    return event?.payload as { ok?: boolean; error?: string } | undefined;
  }
}

/** CapFlow 替身（与观测替身分开以便按用例注入决策）。 */
class FakeCapflow {
  public decision: { readonly blocked: boolean; readonly detail?: string } = { blocked: false };
  public failure: Error | undefined;
  public readonly observed: string[] = [];

  public assess(): { readonly blocked: boolean; readonly detail?: string } {
    if (this.failure !== undefined) throw this.failure;
    return this.decision;
  }

  public observe(toolName: string): void {
    this.observed.push(toolName);
  }
}

/** 造一条带工具事件的会话历史（来源追踪 / 污点派生用）。 */
const seedUntrustedOutput = (recorder: SessionRecorder, callId: string, output: string): void => {
  recorder.toolCall(callId, TOOL_NAMES.webFetch, { url: 'https://example.invalid' });
  recorder.toolResult(callId, true, output);
};

/** 空委托令牌（scope 不覆盖任何工具）。 */
const emptyDelegation = {
  v: 1,
  tokenId: 't1',
  issuerId: 'parent',
  principal: 'user',
  agentId: 'child',
  parentTokenHash: null,
  depth: 1,
  maxDepth: 2,
  authority: { scopes: [] },
  issuedAt: '2026-12-06T00:00:00.000Z',
  expiresAt: '2026-12-07T00:00:00.000Z',
  signature: { algorithm: 'ed25519', keyId: 'k', value: 'v' },
} as unknown as DelegationToken;

test('run：成功路径 + 钩子目标提取（command / path / 工具名）', async () => {
  const fixture = new Fixture({ sessionId: 's-happy' });
  await fixture.executor.run(
    [
      fixture.call('c1', TOOL_NAMES.shell, { command: 'echo hi' }),
      fixture.call('c2', TOOL_NAMES.readFile, { path: 'a.ts' }),
      fixture.call('c3', TOOL_NAMES.grep, {}),
    ],
    fixture.context(),
  );
  assert.deepEqual(fixture.tools.started, ['c1', 'c2', 'c3']);
  assert.deepEqual(fixture.hooks.targets, ['echo hi', 'a.ts', TOOL_NAMES.grep]);
  assert.equal(fixture.resultPayload('c1')?.ok, true);
  assert.equal(fixture.gate.observerUnbound, 1, '审批观测器必须在批末反注册');
});

test('run：参数解析失败与「修复后写类」在任何门禁前拒绝，只读修复仍执行', async () => {
  const fixture = new Fixture({ sessionId: 's-parse' });
  const parsed = { ...fixture.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts' }), parseError: 'bad json' };
  const repairedWrite = { ...fixture.call('c2', TOOL_NAMES.writeFile, { path: 'a.ts' }), repaired: true };
  const repairedRead = { ...fixture.call('c3', TOOL_NAMES.readFile, { path: 'a.ts' }), repaired: true };
  await fixture.executor.run([parsed, repairedWrite, repairedRead], fixture.context());
  assert.deepEqual(fixture.tools.started, ['c3']);
  assert.equal(fixture.resultPayload('c1')?.ok, false);
  assert.match(fixture.resultPayload('c1')?.error ?? '', /参数/u);
  assert.equal(fixture.resultPayload('c2')?.ok, false);
  assert.match(fixture.resultPayload('c2')?.error ?? '', /修复/u);
  assert.equal(fixture.resultPayload('c3')?.ok, true);
});

test('run：委托 scope 不覆盖即拒；覆盖时执行并写委托审计记录', async () => {
  const fixture = new Fixture({ sessionId: 's-delegation', auditRecords: true });
  await fixture.executor.run(
    [fixture.call('c1', TOOL_NAMES.shell, { command: 'ls' })],
    fixture.context({ delegation: emptyDelegation }),
  );
  assert.equal(fixture.resultPayload('c1')?.ok, false);
  assert.match(fixture.resultPayload('c1')?.error ?? '', /authority\.scopes/u);
  assert.deepEqual(fixture.tools.started, []);

  const allowed = { ...emptyDelegation, authority: { scopes: [TOOL_NAMES.readFile] } } as DelegationToken;
  await fixture.executor.run(
    [fixture.call('c2', TOOL_NAMES.readFile, { path: 'a.ts' })],
    fixture.context({ delegation: allowed }),
  );
  assert.deepEqual(fixture.tools.started, ['c2']);
  assert.ok(fixture.recorder.allEvents().some((event) => event.type === 'audit'));
});

test('run：门禁拒绝 / 门禁异常 / 单次授权拒绝都补配对失败结果', async () => {
  const denied = new Fixture({ sessionId: 's-gate-deny' });
  denied.gate.denial = { callId: 'c1', ok: false, error: 'policy says no' };
  await denied.executor.run([denied.call('c1', TOOL_NAMES.shell, { command: 'rm -rf /' })], denied.context());
  assert.equal(denied.resultPayload('c1')?.ok, false);
  assert.equal(denied.resultPayload('c1')?.error, 'policy says no');
  assert.deepEqual(denied.observers.calibration, [{ id: 'c1', outcome: 1 }]);

  const broken = new Fixture({ sessionId: 's-gate-boom' });
  broken.gate.failure = new Error('gate exploded');
  await broken.executor.run([broken.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], broken.context());
  assert.equal(broken.resultPayload('c1')?.ok, false);
  assert.match(broken.resultPayload('c1')?.error ?? '', /gate exploded/u);

  const authLedger = new FakeAuthLedger();
  authLedger.consumeOk = false;
  const authFixture = new Fixture({ sessionId: 's-auth2', auth: authLedger, policySnapshotHash: 'a'.repeat(64) });
  await authFixture.executor.run([authFixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], authFixture.context());
  assert.equal(authFixture.resultPayload('c1')?.ok, false);
  assert.match(authFixture.resultPayload('c1')?.error ?? '', /单次授权校验失败（ALREADY_USED）/u);
  assert.equal(authLedger.issued, 1);
  assert.deepEqual(authFixture.tools.started, []);
});

test('缺失策略摘要时拒绝签发授权，工具仍有配对的失败结果', async () => {
  const auth = new FakeAuthLedger();
  const fixture = new Fixture({ sessionId: 's-no-policy', auth });
  await fixture.executor.run([fixture.call('read', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.equal(auth.issued, 0);
  assert.equal(fixture.resultPayload('read')?.ok, false);
  assert.match(fixture.resultPayload('read')?.error ?? '', /SNAPSHOT_MISMATCH/u);
  assert.deepEqual(fixture.tools.started, []);
});

test('run：CapFlow 拒绝 / evaluator 异常 / 成功回授三种路径', async () => {
  const capflow = new FakeCapflow();
  capflow.decision = { blocked: true, detail: 'rule-7' };
  const blockedFixture = new Fixture({ sessionId: 's-capflow-block2', capflow });
  await blockedFixture.executor.run([blockedFixture.call('c1', TOOL_NAMES.shell, { command: 'ls' })], blockedFixture.context());
  assert.equal(blockedFixture.resultPayload('c1')?.ok, false);
  assert.match(blockedFixture.resultPayload('c1')?.error ?? '', /能力数据流/u);
  assert.deepEqual(blockedFixture.tools.started, []);

  const brokenCapflow = new FakeCapflow();
  brokenCapflow.failure = new Error('assess exploded');
  const broken = new Fixture({ sessionId: 's-capflow-broken', capflow: brokenCapflow });
  await broken.executor.run([broken.call('c1', TOOL_NAMES.shell, { command: 'ls' })], broken.context());
  assert.equal(broken.resultPayload('c1')?.ok, false);
  assert.match(broken.resultPayload('c1')?.error ?? '', /能力策略无法裁决/u);

  const allowedCapflow = new FakeCapflow();
  const allowed = new Fixture({ sessionId: 's-capflow-allow', capflow: allowedCapflow });
  await allowed.executor.run([allowed.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], allowed.context());
  assert.deepEqual(allowedCapflow.observed, [TOOL_NAMES.readFile]);
});

test('run：SEC-03 来源追踪——enforce 拒绝、shadow 只记录并放行', async () => {
  const secret = 'UNTRUSTED-SECRET-'.repeat(4);
  const previous = process.env.ATTESTKERN_PROVENANCE_GUARD;
  try {
    process.env.ATTESTKERN_PROVENANCE_GUARD = 'enforce';
    const enforce = new Fixture({ sessionId: 's-prov-enforce' });
    seedUntrustedOutput(enforce.recorder, 'w1', secret);
    await enforce.executor.run(
      [enforce.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: `// ${secret}` })],
      enforce.context(),
    );
    assert.equal(enforce.resultPayload('c1')?.ok, false);
    assert.deepEqual(enforce.tools.started, [], 'enforce 档不得启动工具');

    process.env.ATTESTKERN_PROVENANCE_GUARD = 'shadow';
    const shadow = new Fixture({ sessionId: 's-prov-shadow' });
    seedUntrustedOutput(shadow.recorder, 'w1', secret);
    await shadow.executor.run(
      [shadow.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: `// ${secret}` })],
      shadow.context(),
    );
    assert.deepEqual(shadow.tools.started, ['c1'], 'shadow 档只记录、不改行为');
    assert.equal(shadow.resultPayload('c1')?.ok, true);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_PROVENANCE_GUARD;
    else process.env.ATTESTKERN_PROVENANCE_GUARD = previous;
  }
});

test('run：CTA——enforce 档污点写操作无回执即拒，只读 / shadow / step-up 异常各有出口', async () => {
  const secret = 'TAINTED-OUTPUT-'.repeat(4);
  const enforce = new Fixture({ sessionId: 's-cta-enforce', ctaMode: 'enforce' });
  seedUntrustedOutput(enforce.recorder, 'w1', secret);
  await enforce.executor.run(
    [enforce.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' })],
    enforce.context(),
  );
  assert.equal(enforce.resultPayload('c1')?.ok, false);
  assert.match(enforce.resultPayload('c1')?.error ?? '', /CTA enforce/u);
  assert.deepEqual(enforce.tools.started, []);

  await enforce.executor.run([enforce.call('c2', TOOL_NAMES.readFile, { path: 'a.ts' })], enforce.context());
  assert.deepEqual(enforce.tools.started, ['c2'], '只读效果类不需要 step-up');

  const shadow = new Fixture({ sessionId: 's-cta-shadow', ctaMode: 'shadow' });
  seedUntrustedOutput(shadow.recorder, 'w1', secret);
  await shadow.executor.run(
    [shadow.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' })],
    shadow.context(),
  );
  assert.deepEqual(shadow.tools.started, ['c1'], 'shadow 档不拦');

  const stepUpBroken = new Fixture({
    sessionId: 's-cta-stepup',
    ctaMode: 'enforce',
    stepUp: {
      authorize: async () => {
        throw new Error('step-up exploded');
      },
    },
  });
  seedUntrustedOutput(stepUpBroken.recorder, 'w1', secret);
  await stepUpBroken.executor.run(
    [stepUpBroken.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' })],
    stepUpBroken.context(),
  );
  assert.equal(stepUpBroken.resultPayload('c1')?.ok, false, 'step-up 异常等同未批准');
});

test('run：pre 钩子抛错补失败配对并上报监督；post 钩子抛错不影响已成功结果', async () => {
  const pre = new Fixture({ sessionId: 's-pre' });
  pre.hooks.preFailure = new Error('pre exploded');
  await pre.executor.run([pre.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], pre.context());
  assert.equal(pre.resultPayload('c1')?.ok, false);
  assert.match(pre.resultPayload('c1')?.error ?? '', /pre exploded/u);
  assert.equal(pre.observers.supervisorReports.length, 1);
  assert.equal(pre.observers.supervisorReports[0]?.outcome, 'failure');

  const post = new Fixture({ sessionId: 's-post' });
  post.hooks.postFailure = new Error('post exploded');
  await post.executor.run([post.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], post.context());
  const payload = post.resultPayload('c1');
  assert.equal(payload?.ok, true, 'post 失败不得改写已记录的真实结果');
  assert.match(payload?.error ?? '', /^(?!.*post exploded)/u);
});

test('run：回滚工具成功时落自包含墓碑而非悬空 tool_result', async () => {
  const fixture = new Fixture({ sessionId: 's-rollback' });
  fixture.tools.outcomes.set('c1', { callId: 'c1', ok: true, output: 'rolled back' });
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.rollback, {})], fixture.context());
  const events = fixture.recorder.allEvents();
  assert.ok(events.some((event) => event.type === 'rollback'));
  assert.equal(events.some((event) => event.type === 'tool_result'), false);
});

test('run：资源域闸失败三态（LockError / 普通异常 / 取消）', async () => {
  const lock = new Fixture({ sessionId: 's-lock' });
  lock.resourceGate.failure = new LockError('busy', '锁被占用');
  await lock.executor.run([lock.call('c1', TOOL_NAMES.shell, { command: 'ls' })], lock.context());
  assert.equal(lock.resultPayload('c1')?.ok, false);
  assert.match(lock.resultPayload('c1')?.error ?? '', /锁被占用/u);

  const generic = new Fixture({ sessionId: 's-lock-generic' });
  generic.resourceGate.failure = new Error('gateway down');
  await generic.executor.run([generic.call('c1', TOOL_NAMES.shell, { command: 'ls' })], generic.context());
  assert.equal(generic.resultPayload('c1')?.ok, false);
  assert.match(generic.resultPayload('c1')?.error ?? '', /gateway down/u);

  const cancelled = new Fixture({ sessionId: 's-lock-cancel' });
  cancelled.resourceGate.failure = new CancelledError('user');
  await assert.rejects(
    () => cancelled.executor.run([cancelled.call('c1', TOOL_NAMES.shell, { command: 'ls' })], cancelled.context()),
    (error: unknown) => CancelledError.is(error),
  );
});

test('R31 原生写入确认丢失不得转派 JS，只有派发前根对齐失败才可回退', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-intent-'));
  try {
    for (const mode of ['throw', 'timeout', 'execution-error', 'mismatch', 'sync'] as const) {
      const journal = EffectJournal.open(EffectJournal.pathFor(root, mode));
      const native = new FakeNative();
      let writes = 0;
      if (mode === 'sync') native.syncFailure = new Error('root unavailable');
      native.runTool = call => {
        writes++;
        if (mode === 'throw') throw new Error('reply lost');
        if (mode === 'mismatch' || mode === 'sync') return { callId: 'wrong', ok: true };
        return { callId: call.id, ok: false, errorCode: mode };
      };
      const fixture = new Fixture({ sessionId: mode, native, effectJournal: journal });
      await fixture.executor.run([fixture.call('native-write', TOOL_NAMES.writeFile, {
        path: 'sample.txt', content: 'one',
      })], fixture.context());
      assert.equal(writes, mode === 'sync' ? 0 : 1);
      assert.equal(fixture.tools.started.length, mode === 'sync' ? 1 : 0);
      assert.equal(journal.pending(mode).length, mode === 'sync' ? 0 : 1);
      assert.equal(fixture.resultPayload('native-write')?.ok, mode === 'sync');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('run：native 接管成功 / 失败 / 抛错回退 / 不支持回退 / 特殊工具跳过', async () => {
  const takeover = new FakeNative();
  takeover.result = { callId: 'c1', ok: true, output: 'native-ok' };
  const nativeFixture = new Fixture({ sessionId: 's-native', native: takeover });
  await nativeFixture.executor.run([nativeFixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], nativeFixture.context());
  assert.deepEqual(nativeFixture.tools.started, [], 'native 接管时不得再跑 JS 路径');
  assert.equal(nativeFixture.resultPayload('c1')?.ok, true);
  assert.match(String((nativeFixture.resultPayload('c1') as unknown as { output?: string }).output ?? ''), /native-ok/u);
  assert.equal(nativeFixture.observers.calibration.length, 1);

  const nativeFail = new FakeNative();
  nativeFail.result = { callId: 'c1', ok: false, error: 'native failed' };
  const failFixture = new Fixture({ sessionId: 's-native-fail', native: nativeFail });
  await failFixture.executor.run([failFixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], failFixture.context());
  assert.equal(failFixture.resultPayload('c1')?.ok, false);

  const throwing = new FakeNative();
  throwing.runFailure = new Error('native exploded');
  const fallback = new Fixture({ sessionId: 's-native-throw', native: throwing });
  await fallback.executor.run([fallback.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fallback.context());
  assert.deepEqual(fallback.tools.started, ['c1'], 'native 异常必须回退 JS');

  const unsupported = new FakeNative();
  unsupported.supportsResult = false;
  const js = new Fixture({ sessionId: 's-native-unsupported', native: unsupported });
  await js.executor.run([js.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], js.context());
  assert.deepEqual(js.tools.started, ['c1']);

  const special = new FakeNative();
  special.result = { callId: 'c1', ok: true, output: 'native' };
  const shell = new Fixture({ sessionId: 's-native-shell', native: special });
  await shell.executor.run([shell.call('c1', TOOL_NAMES.shell, { command: 'echo hi' })], shell.context());
  assert.deepEqual(shell.tools.started, ['c1'], 'shell 不得交给 native');
  const rollback = new Fixture({ sessionId: 's-native-rollback', native: special });
  await rollback.executor.run([rollback.call('c1', TOOL_NAMES.rollback, {})], rollback.context());
  assert.deepEqual(rollback.tools.started, ['c1'], 'rollback 不得交给 native');
});

test('run：失败自纠——机读码优先、文案兜底、目录/文件分类、无建议器与无命中保持原样', async () => {
  const advisor = new FakeAdvisor();
  advisor.outputs.push('annotated-file', 'annotated-dir', 'annotated-text', 'annotated-dir-text');
  const fixture = new Fixture({ sessionId: 's-advisor', advisor });
  fixture.tools.outcomes.set('c1', { callId: 'c1', ok: false, error: 'missing', errorCode: 'not-found' });
  fixture.tools.outcomes.set('c2', { callId: 'c2', ok: false, error: 'missing', errorCode: 'not-found' });
  fixture.tools.outcomes.set('c3', { callId: 'c3', ok: false, error: '文件不存在：x.ts' });
  fixture.tools.outcomes.set('c4', { callId: 'c4', ok: false, error: '目录不存在：src' });
  fixture.tools.outcomes.set('c5', { callId: 'c5', ok: false, error: '不存在或不可读：x.ts' });
  fixture.tools.outcomes.set('c6', { callId: 'c6', ok: false, error: 'missing', errorCode: 'not-found' });
  fixture.tools.outcomes.set('c7', { callId: 'c7', ok: false, error: 'unrelated boom' });
  await fixture.executor.run(
    [
      fixture.call('c1', TOOL_NAMES.readFile, { path: 'gone.ts' }),
      fixture.call('c2', TOOL_NAMES.listDir, { path: 'gone' }),
      fixture.call('c3', TOOL_NAMES.readFile, { path: 'x.ts' }),
      fixture.call('c4', TOOL_NAMES.listDir, { path: 'src' }),
      fixture.call('c5', TOOL_NAMES.readFile, { path: 'x.ts' }),
      fixture.call('c6', TOOL_NAMES.readFile, {}),
      fixture.call('c7', TOOL_NAMES.readFile, { path: 'x.ts' }),
    ],
    fixture.context(),
  );
  assert.deepEqual(advisor.calls.map((call) => call.kind), ['file', 'dir', 'file', 'dir', 'file']);
  assert.match(fixture.resultPayload('c1')?.error ?? '', /annotated-file/u);
  assert.match(fixture.resultPayload('c2')?.error ?? '', /annotated-dir/u);
  assert.match(fixture.resultPayload('c3')?.error ?? '', /annotated-text/u);
  assert.match(fixture.resultPayload('c4')?.error ?? '', /annotated-dir-text/u);
  assert.equal(fixture.resultPayload('c6')?.error, 'missing', '无 path 时不注建议');
  assert.equal(fixture.resultPayload('c7')?.error, 'unrelated boom', '非 ENOENT 族原样返回');
});

test('run：批级产出上限与毒工具连败提示', async () => {
  const batch = new Fixture({ sessionId: 's-batch' });
  const calls = Array.from({ length: 11 }, (_unused, index) =>
    batch.call(`c${String(index)}`, TOOL_NAMES.readFile, { path: `f${String(index)}.ts` }),
  );
  await batch.executor.run(calls, batch.context());
  assert.equal(batch.tools.started.length, 11);

  const poison = new Fixture({ sessionId: 's-poison' });
  for (let index = 0; index < 3; index += 1) {
    poison.tools.outcomes.set(`c${String(index)}`, {
      callId: `c${String(index)}`,
      ok: false,
      error: 'same failure',
    });
  }
  await poison.executor.run(
    [0, 1, 2].map((index) => poison.call(`c${String(index)}`, TOOL_NAMES.readFile, { path: 'x.ts' })),
    poison.context(),
  );
  assert.equal(poison.executor.poisonToolNotices().length, 1);
});

test('run：执行期取消不补失败结果（作为 CancelledError 穿透）', async () => {
  const fixture = new Fixture({ sessionId: 's-exec-cancel' });
  fixture.tools.outcomes.set('c1', new CancelledError('user'));
  await assert.rejects(
    () => fixture.executor.run([fixture.call('c1', TOOL_NAMES.shell, { command: 'sleep 10' })], fixture.context()),
    (error: unknown) => CancelledError.is(error),
  );
  assert.equal(fixture.resultPayload('c1'), undefined);
});

test('run：未注入 gate / resourceGate 时按默认实现构造并正常执行', async () => {
  const fixture = new Fixture({ sessionId: 's-defaults', realGate: true, realResourceGate: true });
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.deepEqual(fixture.tools.started, ['c1']);
  assert.equal(fixture.resultPayload('c1')?.ok, true);
});

test('run：capflowSessionContext 闭包可用，并带出委托边继承源', async () => {
  const fixture = new Fixture({ sessionId: 's-session-context', inheritedTask: '父任务指令' });
  let observed: { recentOutputs: readonly string[]; inheritedSources?: readonly string[] | undefined } | undefined;
  fixture.tools.onContext = (context) => {
    observed = context.capflowSessionContext?.();
  };
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.ok(observed !== undefined);
  assert.deepEqual(observed?.inheritedSources, ['父任务指令']);
  assert.ok(Array.isArray(observed?.recentOutputs));
});

test('run：capflowSessionContext 在无继承源时省略 inheritedSources', async () => {
  const fixture = new Fixture({ sessionId: 's-session-context-plain' });
  let observed: { recentOutputs: readonly string[]; inheritedSources?: readonly string[] | undefined } | undefined;
  fixture.tools.onContext = (context) => {
    observed = context.capflowSessionContext?.();
  };
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.ok(observed !== undefined);
  assert.equal(observed?.inheritedSources, undefined);
});

test('run：CTA 注入签名身份时污点信封带签名（shadow 档放行）', async () => {
  const fixture = new Fixture({
    sessionId: 's-cta-signer',
    ctaMode: 'shadow',
    ctaSigner: { runtimeId: () => 'kid-1', sign: () => 'sig-1' },
  });
  seedUntrustedOutput(fixture.recorder, 'w1', 'SIGNED-TAINT-'.repeat(4));
  await fixture.executor.run(
    [fixture.call('c1', TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' })],
    fixture.context(),
  );
  assert.deepEqual(fixture.tools.started, ['c1']);
});

test('run：参数摘要无法序列化时兜底补配对失败结果（不得零痕迹消失）', async () => {
  const fixture = new Fixture({ sessionId: 's-digest-fail' });
  const call = fixture.call('c1', TOOL_NAMES.readFile, { path: BigInt(1) });
  await fixture.executor.run([call], fixture.context());
  assert.equal(fixture.resultPayload('c1')?.ok, false);
  assert.deepEqual(fixture.tools.started, []);
});

test('run：门禁 / 资源闸抛出的取消原样上抛（不伪装成工具失败）', async () => {
  const gateCancel = new Fixture({ sessionId: 's-gate-cancel' });
  gateCancel.gate.failure = new CancelledError('user');
  await assert.rejects(
    () => gateCancel.executor.run([gateCancel.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], gateCancel.context()),
    (error: unknown) => CancelledError.is(error),
  );

  const resourceCancel = new Fixture({ sessionId: 's-resource-cancel' });
  resourceCancel.resourceGate.failure = new CancelledError('timeout');
  const signal = new AbortController().signal;
  await assert.rejects(
    () =>
      resourceCancel.executor.run(
        [resourceCancel.call('c1', TOOL_NAMES.shell, { command: 'ls' })],
        resourceCancel.context({ signal }),
      ),
    (error: unknown) => CancelledError.is(error),
  );
});

test('run：门禁拒绝但无错误文案时仍补配对失败结果（空原因）', async () => {
  const fixture = new Fixture({ sessionId: 's-gate-empty' });
  fixture.gate.denial = { callId: 'c1', ok: false };
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.equal(fixture.resultPayload('c1')?.ok, false);
  assert.equal(fixture.resultPayload('c1')?.error, '');
});

test('run：native 成功路径也回授 CapFlow；syncWorkspaceRoot 抛错时回退 JS', async () => {
  const takeover = new FakeNative();
  takeover.result = { callId: 'c1', ok: true, output: 'native' };
  const capflow = new FakeCapflow();
  const fixture = new Fixture({ sessionId: 's-native-capflow', native: takeover, capflow });
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fixture.context());
  assert.deepEqual(capflow.observed, [TOOL_NAMES.readFile]);

  const syncBroken = new FakeNative();
  syncBroken.syncFailure = new Error('sync exploded');
  syncBroken.result = { callId: 'c1', ok: true, output: 'never' };
  const fallback = new Fixture({ sessionId: 's-native-sync', native: syncBroken });
  await fallback.executor.run([fallback.call('c1', TOOL_NAMES.readFile, { path: 'a.ts' })], fallback.context());
  assert.deepEqual(fallback.tools.started, ['c1'], 'sync 异常必须回退 JS');
});

test('run：失败自纠建议器原样返回时结果不被改写', async () => {
  const advisor = new FakeAdvisor();
  advisor.passthrough = true;
  const fixture = new Fixture({ sessionId: 's-advisor-passthrough', advisor });
  fixture.tools.outcomes.set('c1', { callId: 'c1', ok: false, error: 'missing', errorCode: 'not-found' });
  await fixture.executor.run([fixture.call('c1', TOOL_NAMES.readFile, { path: 'gone.ts' })], fixture.context());
  assert.equal(fixture.resultPayload('c1')?.error, 'missing');
});

