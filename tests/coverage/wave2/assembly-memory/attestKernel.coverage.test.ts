/**
 * 覆盖补测：`bootstrap/attestKernel.ts`（句柄：委托/证书/审计导出/能力清单/诊断/幂等收尾）。
 *
 * 两条路径：
 * 1) **部件注入**——`new AttestKernel(parts)` 用假 agent/端口覆盖错误分支、close 的每个 catch、
 *    drain 超时、能力清单的 undefined/defined 两面；
 * 2) **真实装配**——一次 `AttestKernel.create` 跑通 `exportAat` 与带 timeline 的审计包（成功路径）。
 *
 * 隔离：临时 `attestkern-cov-h-` 工作区 + `KernelEnv.withSnapshot` 注入 `ATTESTKERN_HOME`。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AttestKernel } from '../../../../src/kernel/bootstrap/attestKernel.ts';
import type { AttestKernelParts } from '../../../../src/kernel/bootstrap/attestKernelTypes/attestKernelParts.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-h-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const stubModel: ModelPort = { name: 'stub', generate: async () => ({ text: 'ok' }) };

const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const eventOf = (id: string, sessionId = 'sid-1'): SessionEvent => ({
  id,
  type: 'user',
  sessionId,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { text: 'hello' },
});

interface AgentFlags {
  readonly calls: string[];
  readonly running: string[];
  readonly reserved: string[];
  readonly events: SessionEvent[];
}

const agentOf = (flags: AgentFlags) => ({
  runTask: async (prompt: string, _images?: unknown, _files?: unknown, sessionId?: string) => {
    flags.calls.push('runTask');
    return { sessionId: sessionId ?? 'sid-1', finalText: prompt, persisted: true, events: flags.events };
  },
  resume: async (sessionId: string, prompt: string) => {
    flags.calls.push('resume');
    return { sessionId, finalText: prompt };
  },
  fork: async (_source: string, prompt: string) => {
    flags.calls.push('fork');
    return { sessionId: 'sid-fork', finalText: prompt };
  },
  cancelCurrentRun: (reason: string, sessionId?: string) => {
    flags.calls.push(`cancel:${reason}:${sessionId ?? '*'}`);
  },
  classifyInterjection: async () => ({ related: true, reason: 'topic', score: 1 }),
  eventsOf: async () => flags.events,
  runningSessionIds: () => flags.running,
  reservedSessionIds: () => flags.reserved,
});

interface FakeHandles {
  readonly mcpClose?: () => void;
  readonly mcpServeClose?: () => Promise<void>;
  readonly workbenchClose?: () => Promise<void>;
  readonly pluginDispose?: () => Promise<void>;
  readonly runtimeDispose?: () => Promise<void>;
  readonly receiptsFlush?: () => Promise<void>;
  readonly eventsFlush?: () => Promise<void>;
}

const partsOf = (
  overrides: {
    agentFlags?: AgentFlags;
    signer?: unknown;
    receipts?: unknown;
    certificatesDir?: string;
    handles?: FakeHandles;
  } = {},
): { readonly parts: AttestKernelParts; readonly flags: AgentFlags } => {
  const flags: AgentFlags = overrides.agentFlags ?? {
    calls: [],
    running: [],
    reserved: [],
    events: [eventOf('e1')],
  };
  const built = ConfigFactory.build({
    workspaceRoot: root,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: emptyTools,
  });
  const handles = overrides.handles ?? {};
  const config = {
    ...built,
    ...(handles.pluginDispose === undefined
      ? {}
      : { pluginStack: { disposeAll: handles.pluginDispose } }),
  };
  const events = {
    name: 'fake-events',
    emit: () => undefined,
    ...(handles.eventsFlush === undefined ? {} : { flush: handles.eventsFlush }),
  };
  const runtime = {
    config,
    model: config.model,
    storage: config.storage,
    events,
    approvals: { name: 'auto' },
    sandbox: { name: 'passthrough' },
    tools: { list: () => [] },
    longTermMemory: undefined,
    embedding: undefined,
    evolution: undefined,
    native: undefined,
    ...(handles.runtimeDispose === undefined ? {} : { dispose: handles.runtimeDispose }),
  };
  const receipts =
    overrides.receipts === undefined
      ? undefined
      : {
          issuerId: 'issuer-h',
          signed: true,
          anchored: false,
          persisted: false,
          certificates: false,
          chain: {
            length: () => 0,
            export: () => [],
            tailHash: () => '0'.repeat(64),
          },
          flush: handles.receiptsFlush ?? (async () => undefined),
          pack: () => ({ issuerId: 'issuer-h', exportedAt: '', receipts: [] }),
          signSummary: async () => ({ issuerId: 'issuer-h', count: 0, tailHash: '0'.repeat(64) }),
          trustStore: () => ({}),
          exportBundle: async () => ({ packPath: '', trustPath: '' }),
        };
  const parts = {
    workspaceRoot: root,
    config,
    runtime,
    agent: agentOf(flags),
    model: config.model,
    storage: config.storage,
    events,
    ...(overrides.certificatesDir === undefined ? {} : { certificatesDir: overrides.certificatesDir }),
    ...(overrides.signer === undefined ? {} : { certificateSigner: overrides.signer }),
    ...(receipts === undefined ? {} : { receipts }),
  } as unknown as AttestKernelParts;
  return { parts, flags };
};

const signerOf = () => ({
  kid: 'kid-h',
  alg: 'EdDSA' as const,
  sign: async (bytes: Uint8Array) => bytes,
});

test('委托：runTask / resume / fork 透传，cancel 与插话判定可达', async () => {
  const { parts, flags } = partsOf();
  const kernel = new AttestKernel(parts);
  const run = await kernel.runTask('task-1', [], [], 'sid-explicit');
  assert.equal(run.sessionId, 'sid-explicit');
  const resumed = await kernel.resume('sid-2', 'task-2');
  assert.equal(resumed.sessionId, 'sid-2');
  const forked = await kernel.fork('sid-2', 'task-3');
  assert.equal(forked.sessionId, 'sid-fork');
  const decision = await kernel.classifyInterjection('sid-1', 'follow up');
  assert.equal(decision?.related, true);
  kernel.cancel('timeout', 'sid-1');
  kernel.cancel();
  assert.deepEqual(flags.calls, ['runTask', 'resume', 'fork', 'cancel:timeout:sid-1', 'cancel:user:*']);
});

test('capabilities：句柄缺失/存在两面都如实投影', () => {
  const absent = new AttestKernel(partsOf().parts);
  const sparse = absent.capabilities();
  assert.equal(sparse.workbench, undefined);
  assert.equal(sparse.mcp, undefined);
  assert.equal(sparse.mcpServe, undefined);
  assert.equal(sparse.receipts, undefined);
  assert.equal(sparse.telemetry, false);
  assert.equal(sparse.securityPosture.receiptsSigned, false);

  const handleParts = partsOf({ receipts: {} });
  const withHandles = new AttestKernel({
    ...handleParts.parts,
    workbench: {
      host: '127.0.0.1',
      port: 1,
      url: 'http://127.0.0.1:1',
      token: 't',
      hub: {},
      server: { close: async () => undefined },
    },
    mcp: { tools: ['remote_a'], bridge: { close: () => undefined } },
    mcpServe: {
      host: '127.0.0.1',
      port: 2,
      url: 'http://127.0.0.1:2/mcp',
      server: { close: async () => undefined },
    },
  } as unknown as AttestKernelParts);
  const full = withHandles.capabilities();
  assert.deepEqual(full.workbench, { host: '127.0.0.1', port: 1, url: 'http://127.0.0.1:1' });
  assert.deepEqual(full.mcp, { tools: ['remote_a'] });
  assert.deepEqual(full.mcpServe, { url: 'http://127.0.0.1:2/mcp' });
  assert.equal(full.receipts?.issuerId, 'issuer-h');
  assert.equal(full.securityPosture.receiptsSigned, true);
});

test('close：幂等、取消 shutdown、按序释放全部句柄；关闭后拒绝新回合', async () => {
  const counters = {
    mcp: 0,
    mcpServe: 0,
    workbench: 0,
    plugins: 0,
    dispose: 0,
    receipts: 0,
    events: 0,
    order: [] as string[],
  };
  const { parts, flags } = partsOf({
    receipts: {},
    handles: {
      receiptsFlush: async () => {
        counters.receipts += 1;
        counters.order.push('receipts');
      },
      eventsFlush: async () => {
        counters.events += 1;
        counters.order.push('events');
      },
      pluginDispose: async () => {
        counters.plugins += 1;
        counters.order.push('plugins');
      },
      runtimeDispose: async () => {
        counters.dispose += 1;
        counters.order.push('dispose');
      },
    },
  });
  const kernel = new AttestKernel({
    ...parts,
    mcp: {
      tools: [],
      bridge: {
        close: () => {
          counters.mcp += 1;
          counters.order.push('mcp');
        },
      },
    },
    mcpServe: {
      host: '127.0.0.1',
      port: 3,
      url: 'http://127.0.0.1:3/mcp',
      server: {
        close: async () => {
          counters.mcpServe += 1;
          counters.order.push('mcpServe');
        },
      },
    },
    workbench: {
      host: '127.0.0.1',
      port: 4,
      url: 'http://127.0.0.1:4',
      token: undefined,
      hub: {},
      server: {
        close: async () => {
          counters.workbench += 1;
          counters.order.push('workbench');
        },
      },
    },
  } as unknown as AttestKernelParts);

  const first = kernel.close();
  const second = kernel.close();
  assert.equal(first, second, '同一实例多次 close 返回同一 promise');
  await first;
  await kernel.close();
  assert.equal(counters.mcp, 1);
  assert.equal(counters.mcpServe, 1);
  assert.equal(counters.workbench, 1);
  assert.equal(counters.plugins, 1);
  assert.equal(counters.dispose, 1);
  assert.equal(counters.receipts, 1);
  assert.equal(counters.events, 1);
  assert.ok(flags.calls.includes('cancel:shutdown:*'));
  assert.deepEqual(counters.order, ['mcp', 'mcpServe', 'plugins', 'dispose', 'receipts', 'events', 'workbench']);

  await assert.rejects(kernel.runTask('late'), /内核已关闭/);
  await assert.rejects(kernel.resume('sid-1', 'late'), /内核已关闭/);
  await assert.rejects(kernel.fork('sid-1', 'late'), /内核已关闭/);
});

test('close：每个句柄失败都被吞掉并留痕，close 仍 resolve', async () => {
  const thrower = async (): Promise<void> => {
    throw new Error('boom');
  };
  const { parts } = partsOf({
    receipts: {},
    handles: {
      receiptsFlush: thrower,
      eventsFlush: thrower,
      pluginDispose: thrower,
      runtimeDispose: thrower,
    },
  });
  const kernel = new AttestKernel({
    ...parts,
    mcp: { tools: [], bridge: { close: () => { throw new Error('mcp boom'); } } },
    mcpServe: {
      host: '127.0.0.1',
      port: 5,
      url: 'http://127.0.0.1:5/mcp',
      server: { close: thrower },
    },
    workbench: {
      host: '127.0.0.1',
      port: 6,
      url: 'http://127.0.0.1:6',
      token: undefined,
      hub: {},
      server: { close: thrower },
    },
  } as unknown as AttestKernelParts);
  await assert.doesNotReject(kernel.close());
});

test('close：drain 有界等待超时后继续收口（不无限等挂死回合）', async () => {
  const flags: AgentFlags = {
    calls: [],
    running: ['r-1'],
    reserved: ['q-1'],
    events: [],
  };
  const { parts } = partsOf({ agentFlags: flags });
  const kernel = new AttestKernel(parts);
  await assert.doesNotReject(kernel.close({ drainTimeoutMs: 0 }));
  assert.ok(flags.calls.includes('cancel:shutdown:*'));
});

test('close：drain 轮询直到在跑会话清空（正常路径，非超时）', async () => {
  const flags: AgentFlags = { calls: [], running: ['r-poll'], reserved: [], events: [] };
  const { parts } = partsOf({ agentFlags: flags });
  const kernel = new AttestKernel(parts);
  setTimeout(() => {
    flags.running.length = 0;
  }, 20);
  await assert.doesNotReject(kernel.close({ drainTimeoutMs: 2_000 }));
  assert.deepEqual(flags.running, []);
});

test('certificate / 审计导出 / AAT：缺签名器、空选择、无事件都 fail-closed', async () => {
  const bare = new AttestKernel(partsOf().parts);
  await assert.rejects(bare.certificate('sid-1'), /需要回执签名器/);
  await assert.rejects(bare.exportAuditBundle(['sid-1']), /审计包需要回执签名器/);
  await assert.rejects(bare.exportDisclosurePack([{ sessionId: 'sid-1', indices: [0] }]), /需要回执签名器/);

  const signedParts = partsOf({ receipts: {}, signer: signerOf(), agentFlags: { calls: [], running: [], reserved: [], events: [] } });
  const signed = new AttestKernel(signedParts.parts);
  await assert.rejects(signed.certificate('sid-1'), /没有事件/);
  await assert.rejects(signed.exportAuditBundle([]), /至少一个 sessionId/);
  await assert.rejects(signed.exportAuditBundle(['sid-empty']), /没有事件，无法打包/);
  await assert.rejects(signed.exportDisclosurePack([]), /至少一个会话/);
  await assert.rejects(
    signed.exportDisclosurePack([{ sessionId: 'sid-empty', indices: [0] }]),
    /没有事件，无法披露/,
  );
  await assert.rejects(signed.exportAat('sid-empty'), /没有事件，无法导出 AAT/);
});

test('证书自动落盘：runTask 后按 safeFilePart 写 <certificatesDir>/<sessionId>.json', async () => {
  const certificatesDir = join(root, 'certs');
  const { parts } = partsOf({
    signer: signerOf(),
    certificatesDir,
    agentFlags: { calls: [], running: [], reserved: [], events: [eventOf('e1', 'sid-1')] },
  });
  const kernel = new AttestKernel(parts);
  await kernel.storage.save('sid-1', [eventOf('e1')]);
  await kernel.runTask('with certificate');
  assert.equal(existsSync(certificatesDir), true, 'issueCertificate 应创建证书目录');
  const written = readFileSync(join(certificatesDir, 'sid-1.json'), 'utf8');
  const parsed = JSON.parse(written) as { certificate: { sessionId: string; eventCount: number } };
  assert.equal(parsed.certificate.sessionId, 'sid-1');
  assert.equal(parsed.certificate.eventCount, 1);
});

test('诊断：无观测端口也能产出健康报告；接上预算/台账读数后同样可读', () => {
  const plain = new AttestKernel(partsOf().parts);
  const report = plain.diagnostics();
  assert.ok(typeof report.summary === 'string');
  assert.ok(Array.isArray(report.sections));
  assert.ok(report.sections.length > 0);

  const { parts } = partsOf();
  const instrumented = new AttestKernel({
    ...parts,
    runtime: {
      ...(parts.runtime as unknown as Record<string, unknown>),
      budgetDegrade: {
        spentUsd: 2,
        limitUsd: 10,
        shouldDegrade: false,
      },
      contextCacheReadout: { latest: () => ({ hitRate: 0.5 }) },
      toolResultBudgetReadout: { latest: () => ({ used: 1, budget: 10 }) },
    },
  } as unknown as AttestKernelParts);
  const rich = instrumented.diagnostics();
  assert.ok(typeof rich.summary === 'string');
  // 第二次调用复用同一哨兵（惰性单例），不重复构造。
  assert.equal(instrumented.diagnostics().sections.length, rich.sections.length);
});

test('真实装配：导出 AAT 与带 timeline 的审计包（成功路径）', async () => {
  const workspaceRoot = join(root, 'real-kernel');
  mkdirSync(workspaceRoot, { recursive: true });
  const kernel = await KernelEnv.withSnapshot({ [ENV.home]: join(root, 'real-home') }, () =>
    AttestKernel.create({
      workspaceRoot,
      model: new MockModel(),
      storage: new MemoryStorage(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      workbench: false,
      receipts: { issuerId: 'h-attestkern-kernel' },
      maxSteps: 2,
    }),
  );
  try {
    const result = await kernel.runTask('hello from coverage');
    const aatDir = join(root, 'aat-out');
    const aat = await kernel.exportAat(result.sessionId, aatDir);
    assert.ok(aat.records.length >= 1, 'AAT 至少应有会话结束记录');
    assert.equal(aat.verdict.ok, true);
    assert.equal(existsSync(join(aatDir, 'aat.json')), true);
    assert.equal(existsSync(join(aatDir, 'digest.txt')), true);

    const bundleDir = join(root, 'bundle-out');
    const bundle = await kernel.exportAuditBundle(
      [result.sessionId],
      bundleDir,
      undefined,
      undefined,
      { timeline: true },
    );
    assert.ok(bundle.timelineHtml !== undefined);
    assert.ok(bundle.timelinePath !== undefined);
    assert.equal(existsSync(bundle.timelinePath), true);

    // 缺省目录分支：审计包 / AAT / 披露包都落在 <workspace>/.attestkern 下。
    const defaultBundle = await kernel.exportAuditBundle([result.sessionId]);
    assert.ok(defaultBundle.bundlePath !== undefined);
    assert.ok(defaultBundle.bundlePath.includes('.attestkern'));
    const defaultAat = await kernel.exportAat(result.sessionId);
    assert.ok(defaultAat.aatPath.includes('.attestkern'));
    const disclosure = await kernel.exportDisclosurePack([
      { sessionId: result.sessionId, indices: [0] },
    ]);
    assert.ok(disclosure.packPath.includes('.attestkern'));
    assert.ok(disclosure.digest.length === 64);

    const explicitDisclosure = await kernel.exportDisclosurePack(
      [{ sessionId: result.sessionId, indices: [0] }],
      join(root, 'disclosure-out'),
    );
    assert.ok(explicitDisclosure.packPath.startsWith(join(root, 'disclosure-out')));

    // 交付编码模式（manifest + 分片）的 timeline 与无 timeline 两条返回分支。
    const deliveryDir = join(root, 'delivery-out');
    const delivery = await kernel.exportAuditBundle(
      [result.sessionId],
      deliveryDir,
      { gzip: true, shardBytes: 512 },
      undefined,
      { timeline: true },
    );
    assert.ok(delivery.manifestPath !== undefined);
    assert.ok(delivery.timelinePath !== undefined);
    assert.ok((delivery.partPaths?.length ?? 0) > 0);
    const deliveryPlain = await kernel.exportAuditBundle(
      [result.sessionId],
      join(root, 'delivery-plain'),
      { gzip: true },
    );
    assert.ok(deliveryPlain.manifestPath !== undefined);
    assert.equal(deliveryPlain.timelinePath, undefined);

    // reliability 报告进入包/AAT 摘要（可选参数分支）。
    const reliability = {
      schemaVersion: 1 as const,
      generatedAt: '2026-01-01T00:00:00.000Z',
      sampleSize: 1,
      passAt1: 1,
      passAtK: true,
      passAllK: true,
      tokens: 10,
      wallMs: 5,
      tokensPerSolved: 10,
    };
    const withReliability = await kernel.exportAuditBundle(
      [result.sessionId],
      join(root, 'reliability-bundle'),
      undefined,
      reliability,
    );
    assert.ok(withReliability.bundlePath !== undefined);
    const aatWithReliability = await kernel.exportAat(
      result.sessionId,
      join(root, 'reliability-aat'),
      reliability,
    );
    assert.ok(aatWithReliability.records.length >= 1);
  } finally {
    await kernel.close();
  }
});
