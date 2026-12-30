import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, test, vi } from 'vitest';
import * as sdk from '../../src/index.ts';

type HostKernel = Pick<sdk.AttestKernel, 'runTask' | 'deliveryReport' | 'close' | 'cancel'>
  & Partial<Pick<sdk.AttestKernel, 'shutdownReport'>>;
type Streams = { output: Writable; diagnostics: Writable; writeTimeoutMs?: number };
type Options = { strict?: boolean; signal?: AbortSignal; requireAudit?: boolean; timeoutMs?: number };
type TaskHost = { run(prompt: string, options?: Options): Promise<number> };
const source = new URL('../../examples/ci.mjs', import.meta.url).href;
const { CiHost } = await import(source) as {
  CiHost: {
    new (kernel: HostKernel, streams: Streams): TaskHost;
    demo(api: typeof sdk, options: Streams & Options): Promise<number>;
  };
};

const workspaceRoot = await mkdtemp(join(tmpdir(), 'ci-host-contract-'));
let kernel: sdk.AttestKernel;
beforeAll(async () => {
  kernel = await sdk.AttestKernel.create({
    workspaceRoot, model: new sdk.MockModel(), storage: new sdk.MemoryStorage(), approvals: new sdk.DenyApproval(),
    sandbox: new sdk.PolicySandbox({ workspaceRoot, allowCommands: false }),
    receipts: false, telemetry: false, workbench: false, config: { selfVerify: { enabled: false } },
  });
});
afterAll(async () => {
  try {
    await kernel?.close();
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

const secret = 'CI_PRIVATE_PAYLOAD';
const sink = (lines: string[]): Writable => new Writable({
  write: (chunk, _encoding, done) => { lines.push(String(chunk)); done(); },
});
const recording = () => {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, streams: { output: sink(lines), diagnostics: sink(errors) } };
};
const events = (lines: string[], code: number) => {
  assert.equal(lines.length, 2);
  const rows = lines.map(line => {
    assert.equal(line.endsWith('\n'), true);
    assert.ok(!line.includes(secret));
    return JSON.parse(line) as Record<string, unknown>;
  });
  const [first, last] = [rows[0]!, rows[1]!];
  assert.deepEqual(rows.map(row => [row['schemaVersion'], row['seq'], row['type']]),
    [[1, 1, 'started'], [1, 2, 'completed']]);
  assert.equal(first['sessionId'], last['sessionId']);
  assert.equal(last['exitCode'], code);
  assert.equal(last['deliverable'], code === 0);
  return last;
};
const kernelWith = (overrides: Partial<HostKernel> = {}): HostKernel => ({
  runTask: async (_prompt, _images, _files, sessionId) => ({
    sessionId: sessionId!, persisted: true, events: [], steps: 1, finalText: secret,
  }),
  deliveryReport: kernel.deliveryReport,
  cancel: () => undefined,
  close: async () => undefined,
  ...overrides,
});

test('强制审计必须经过真实签证与持久回执收口，后续收口失败不能被日志吞掉', async () => {
  for (const fail of [false, true]) {
    const root = await mkdtemp(join(workspaceRoot, 'audit-'));
    const audited = await sdk.AttestKernel.create({
      workspaceRoot: root,
      model: { name: 'audit-local', generate: async () => ({ text: 'OK' }) },
      storage: new sdk.MemoryStorage(), approvals: new sdk.DenyApproval(),
      sandbox: new sdk.PolicySandbox({ workspaceRoot: root, allowCommands: false }),
      receipts: { persist: true, certificates: true, issuerId: 'ci-audit' },
      workbench: false, telemetry: false, config: { selfVerify: { enabled: false } },
    });
    const { lines, streams } = recording();
    const runTask: HostKernel['runTask'] = async (...args) => {
      const task = await audited.runTask(...args);
      if (fail) vi.spyOn(audited.receipts!, 'flush').mockRejectedValueOnce(new Error(secret));
      return task;
    };
    const host = new CiHost({
      runTask, deliveryReport: audited.deliveryReport,
      close: audited.close.bind(audited), cancel: audited.cancel.bind(audited),
      shutdownReport: audited.shutdownReport.bind(audited),
    }, streams);
    const code = await host.run('Issue evidence.', { strict: false, requireAudit: true });
    const last = events(lines, code);
    assert.equal(last['certificate'], 'issued');
    assert.equal(code, fail ? 50 : 0);
    assert.equal(audited.shutdownReport().auditConfirmed, !fail);
    assert.equal(audited.shutdownReport().steps.receipts, fail ? 'failed' : 'complete');
    if (fail) {
      assert.deepEqual(last['reasons'], ['close-failed']);
      await assert.rejects(audited.close(), /强制审计/u);
    }
  }
});

test('签证核验拒绝不匹配的回执，关闭也需等待最后一次签证真正写回', async () => {
  const root = await mkdtemp(join(workspaceRoot, 'audit-pending-'));
  const audited = await sdk.AttestKernel.create({
    workspaceRoot: root,
    model: { name: 'audit-local', generate: async () => ({ text: 'OK' }) },
    storage: new sdk.MemoryStorage(), approvals: new sdk.DenyApproval(),
    sandbox: new sdk.PolicySandbox({ workspaceRoot: root, allowCommands: false }),
    receipts: { persist: true, certificates: true, issuerId: 'ci-drain-certificate' },
    workbench: false, telemetry: false, config: { selfVerify: { enabled: false } },
  });
  const receipts = audited.receipts!;
  const release = Promise.withResolvers<void>();
  try {
    const binding = receipts.chain.summary();
    const marker = vi.spyOn(receipts.chain, 'summary').mockReturnValue({ ...binding, issuerId: 'other' });
    const invalid = await audited.runTask('Refuse an unrelated receipt.');
    marker.mockRestore();
    assert.equal(invalid.certificateIssued, undefined);
    assert.match(invalid.certificateError ?? '', /自动签证核验未通过/u);
    assert.equal(audited.deliveryReport(invalid).certificate, 'error');

    const trust = vi.spyOn(receipts, 'trustStore').mockReturnValue({});
    const unconfirmed = await audited.runTask('No trusted key.');
    trust.mockRestore();
    assert.equal(unconfirmed.certificateIssued, undefined);
    assert.equal(audited.deliveryReport(unconfirmed).certificate, 'not-evaluated');

    const entered = Promise.withResolvers<void>();
    const flush = receipts.flush.bind(receipts);
    vi.spyOn(receipts, 'flush').mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      await flush();
    });
    const running = audited.runTask('Issue the final certificate.');
    await entered.promise;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    let closed = false;
    const close = audited.close({ requireAudit: true }).then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(100);
    assert.equal(closed, false);
    assert.equal(audited.shutdownReport().steps.drain, undefined);
    release.resolve();
    assert.equal((await running).certificateIssued, true);
    await vi.advanceTimersByTimeAsync(100);
    await close;
    assert.equal(audited.shutdownReport().auditConfirmed, true);
  } finally {
    vi.useRealTimers();
    release.resolve();
    await audited.close();
  }
});

test('缺签证或未确认落盘不允许作为强制审计成功，普通调用保留可选语义', async () => {
  for (const requireAudit of [false, true]) {
    for (const certificateError of [secret, undefined]) {
      const { lines, streams } = recording();
      const host = new CiHost(kernelWith({
        runTask: async (_prompt, _images, _files, sessionId) => ({
          sessionId: sessionId!, persisted: true, events: [], steps: 1, finalText: secret,
          ...(certificateError && { certificateError }),
        }),
      }), streams);
      const code = await host.run('local', { strict: false, requireAudit, timeoutMs: 3000 });
      const last = events(lines, code);
      assert.equal(code, requireAudit ? 50 : 0);
      assert.equal(last['certificate'], certificateError ? 'error' : 'not-evaluated');
      if (requireAudit) assert.deepEqual(last['reasons'], ['certificate-unconfirmed', 'audit-unconfirmed']);
    }
  }
});

test('CI 等待首条输出期间耗尽总时间，不得再提交任务，仍要请求关闭', async () => {
  const { lines, streams } = recording();
  const runTask = vi.fn(kernelWith().runTask);
  const close = vi.fn(kernelWith().close);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const output = new Writable({
      write: (chunk, _encoding, done) => {
        lines.push(String(chunk));
        vi.setSystemTime(Date.now() + 1000);
        done();
      },
    });
    const host = new CiHost(kernelWith({ runTask, close }), { ...streams, output });
    assert.equal(await host.run('local', { timeoutMs: 1000 }), 50);
    assert.equal(runTask.mock.calls.length, 0);
    assert.equal(close.mock.calls.length, 1);
    const last = events(lines, 50);
    assert.equal(last['phase'], 'not-dispatched');
    assert.deepEqual(last['reasons'], ['task-not-dispatched', 'close-unconfirmed']);
  } finally { vi.useRealTimers(); }
});

test.each(['runTask', 'close'])('CI 任务与关闭共用时限，超时标未知，不自动重发 %s', async stage => {
  const { lines, streams } = recording();
  const cancel = vi.fn();
  const hanging = vi.fn(() => new Promise<never>(() => undefined));
  const host = new CiHost(kernelWith({ cancel, [stage]: hanging }), streams);
  const code = await host.run('local', { strict: false, timeoutMs: 40 });
  const last = events(lines, code);
  assert.equal(code, 50);
  assert.equal(hanging.mock.calls.length, 1);
  assert.equal(cancel.mock.calls.length, stage === 'runTask' ? 1 : 0);
  assert.equal((last['reasons'] as string[])[0], stage === 'runTask' ? 'task-unconfirmed' : 'close-unconfirmed');
});

test('CI 默认离线 mock 可执行，严格模式缺少真实验证不得放行', async () => {
  for (const strict of [false, true]) {
    const { lines, errors, streams } = recording();
    const expected = strict ? 10 : 0;
    assert.equal(await CiHost.demo(sdk, { ...streams, strict }), expected);
    const end = events(lines, expected);
    assert.equal(end['mode'], 'mock');
    assert.equal(end['strict'], strict);
    assert.equal(end['phase'], 'returned');
    assert.equal(errors.length, strict ? 1 : 0);
  }
});

test('CI 按公开交付报告选择退出码，同时拒绝重复提交和原始输出', async () => {
  const scenarios: readonly [number, Partial<sdk.AgentResult>][] = [
    [10, {}],
    [20, { verificationState: 'failed' }],
    [30, { verification: { schemaVersion: 1, source: 'turn-end', state: 'inconclusive', reason: 'denied' } }],
    [40, { interrupted: true }],
    [50, { persisted: false, persistenceError: secret, interrupted: true }],
  ];
  for (const [code, change] of scenarios) {
    const { lines, errors, streams } = recording();
    let submissions = 0;
    let closed = 0;
    const host = new CiHost(kernelWith({
      runTask: async (_prompt, _images, _files, sessionId) => {
        submissions++;
        return { sessionId: sessionId!, persisted: true, events: [], steps: 1, finalText: secret, ...change };
      },
      close: async () => { closed++; },
    }), streams);
    assert.equal(await host.run(secret), code);
    assert.equal(await host.run(secret), 60);
    assert.equal(submissions, 1);
    assert.equal(closed, 1);
    assert.equal(events(lines, code)['mode'], 'host');
    assert.ok(!errors.join('').includes(secret));
  }
});

test('CI 严格出口拒绝拼接成功报告中的未保存、未验证、跳过及部分审查', async () => {
  for (const change of [
    { persisted: false }, { persisted: null }, { verification: 'unknown' as const },
    { verification: 'stale' as const }, { review: 'skipped' as const }, { coverage: 'partial' as const }, {},
  ]) {
    const { lines, streams } = recording();
    const host = new CiHost(kernelWith({
      deliveryReport: result => ({
        ...kernel.deliveryReport(result), persisted: true, verification: 'passed',
        review: 'completed', coverage: 'complete', ...change,
      }),
    }), streams);
    const code = Object.keys(change).length ? 60 : 0;
    assert.equal(await host.run(secret, { strict: true }), code);
    assert.deepEqual(events(lines, code)['reasons'], code === 60 ? ['invalid-report'] : []);
  }
});

test('CI 关闭失败保留首个失败、保存结果和全部原因', async () => {
  const { lines, streams } = recording();
  const host = new CiHost(kernelWith({
    runTask: async (_prompt, _images, _files, sessionId) => ({
      sessionId: sessionId!, persisted: true, steps: 1, events: [],
      verification: { schemaVersion: 1, state: 'failed', source: 'turn-end', reason: 'failed-tests' },
    }),
    close: async () => { throw new Error(secret); },
  }), streams);
  assert.equal(await host.run(secret), 50);
  const end = events(lines, 50);
  assert.equal(end['persisted'], true);
  assert.deepEqual(end['reasons'], ['tests-failed', 'verification-required', 'review-required', 'close-failed']);
});

test('CI 关闭阶段收到取消不能覆盖此前确认的失败、保存事实和原因', async () => {
  const { lines, streams } = recording();
  const controller = new AbortController();
  let cancellations = 0;
  const host = new CiHost(kernelWith({
    runTask: async (_prompt, _images, _files, sessionId) => ({
      sessionId: sessionId!, persisted: true, steps: 1, events: [], verificationState: 'failed',
      verification: { schemaVersion: 1, state: 'failed', source: 'turn-end', reason: 'failed-tests' },
    }),
    close: async () => { controller.abort(); },
    cancel: () => { cancellations++; },
  }), streams);
  assert.equal(await host.run(secret, { signal: controller.signal }), 20);
  const end = events(lines, 20);
  assert.equal(end['verification'], 'failed');
  assert.equal(end['persisted'], true);
  assert.deepEqual(end['reasons'], ['tests-failed', 'verification-required', 'review-required']);
  assert.equal(cancellations, 0);
});

test('CI 对取消和断流停止当前会话，不重发，不产生重复终态', async () => {
  for (const disconnect of [false, true]) {
    const { lines, errors, streams } = recording();
    const controller = new AbortController();
    let cancelled = 0;
    let submitted = 0;
    let closed = 0;
    let active: string | undefined;
    const host = new CiHost(kernelWith({
      runTask: async (_prompt, _images, _files, sessionId) => {
        submitted++;
        active = sessionId;
        if (disconnect) streams.output.emit('error', new Error(secret));
        else controller.abort();
        throw new Error(secret);
      },
      cancel: (reason, sessionId) => {
        assert.equal(reason, disconnect ? 'shutdown' : 'user');
        assert.equal(sessionId, active);
        cancelled++;
      },
      close: async () => { closed++; },
    }), streams);
    assert.equal(await host.run(secret, { signal: controller.signal }), disconnect ? 50 : 40);
    assert.equal(cancelled, 1);
    assert.equal(submitted, 1);
    assert.equal(closed, 1);
    if (disconnect) assert.equal(lines.length, 1);
    else events(lines, 40);
    assert.equal(streams.output.listenerCount('error'), 0);
    assert.ok(!errors.join('').includes(secret));
  }
});

test('CI 启动前取消、输出管道破裂都不提交，异常内容不出现在协议或诊断', async () => {
  let submissions = 0;
  const fail = kernelWith({ runTask: async () => { submissions++; throw new Error(secret); } });
  const { lines, errors, streams } = recording();
  assert.equal(await new CiHost(fail, streams).run(secret, { signal: AbortSignal.abort() }), 40);
  events(lines, 40);
  const broken = new Writable({ write: (_chunk, _encoding, done) => done(new Error(secret)) });
  assert.equal(await new CiHost(fail, { ...streams, output: broken }).run(secret), 50);
  const blocked = new Writable({ write: () => undefined });
  assert.equal(await new CiHost(fail, { ...streams, output: blocked, writeTimeoutMs: 10 }).run(secret), 50);
  blocked.destroy();
  assert.equal(submissions, 0);
  lines.length = 0;
  assert.equal(await new CiHost(fail, streams).run(secret), 60);
  events(lines, 60);
  assert.equal(submissions, 1);
  assert.ok(!errors.join('').includes(secret));
});

test('CI 不转发不识别的原因或关闭异常，关闭失败须先查原会话', async () => {
  for (const closeFails of [false, true]) {
    const { lines, errors, streams } = recording();
    const host = new CiHost(kernelWith({
      deliveryReport: (result, requirements) => ({
        ...kernel.deliveryReport(result, requirements), reasons: [secret],
      }),
      close: async () => { if (closeFails) throw new Error(secret); },
    }), streams);
    const code = closeFails ? 50 : 60;
    assert.equal(await host.run(secret), code);
    const end = events(lines, code);
    assert.equal(end['nextAction'], closeFails ? 'reconcile-session' : 'inspect-host');
    assert.ok(!errors.join('').includes(secret));
  }
});
