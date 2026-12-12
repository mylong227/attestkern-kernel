/**
 * 分域覆盖率收口（cov-200d）· bootstrap：句柄级残差分支。
 *
 * 覆盖目标（`cov-rows9.csv` 中 bootstrap 域的未覆盖语句/分支）：
 *  - `AttestKernel.capabilities`：RBAC / 自验证 / 校准放行 / principal 在位时的能力投影；
 *  - `AttestKernel.certificate`：有签名器但无回执句柄（`receipts?.flush()` 的缺席分支）；
 *  - `AttestKernel.exportAat`：identity 在位（runtimeId / L1 信任级）与 principal 透传；
 *    AAT 复核失败即拒导出（时序回退的记录链）；
 *  - `AttestKernel.exportDisclosurePack`：回执链含所选会话之外的回执 ⇒ 不绑定链前缀；
 *  - `KernelSentinel`：遥测链破损且 brokenAt/reason 缺省时的可读细节；
 *  - `ModelShortcutResolver`：预设指向未登记适配器类型时 fail-closed。
 *
 * 装配方式与既有 wave2 判据同形：`new AttestKernel(parts)` 注入假 agent / 端口，
 * 临时工作区前缀 `attestkern-cov-200d-boot-`。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { KernelSentinel } from '../../../../src/kernel/bootstrap/kernelSentinel.ts';
import { ModelShortcutResolver } from '../../../../src/kernel/bootstrap/modelShortcut/modelShortcutResolver.ts';
import { AttestKernel } from '../../../../src/kernel/bootstrap/attestKernel.ts';
import type { AttestKernelParts } from '../../../../src/kernel/bootstrap/attestKernelTypes/attestKernelParts.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { AttestKernel as AttestKernelType } from '../../../../src/kernel/bootstrap/attestKernel.ts';
import type { ReceiptSigner } from '../../../../src/kernel/receipts/receiptChain.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const roots: string[] = [];

/** 新建独立临时工作区。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-200d-boot-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const stubModel: ModelPort = new MockModel();
const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

/** 一条会话事件。 */
const eventOf = (
  id: string,
  type: SessionEvent['type'],
  sessionId: string,
  timestamp: string,
  payload: unknown,
): SessionEvent => ({ id, type, sessionId, timestamp, seq: 1, payload });

/** 假签名器（与 wave2 判据同一约定：签名字节即原文）。 */
const signerOf = (): ReceiptSigner => ({
  kid: 'kid-200d',
  alg: 'EdDSA',
  sign: async (bytes: Uint8Array) => bytes,
});

interface PartsOptions {
  readonly workspaceRoot: string;
  readonly events: readonly SessionEvent[];
  readonly config?: Record<string, unknown> | undefined;
  readonly receipts?: AttestKernelParts['receipts'] | undefined;
  readonly signer?: ReceiptSigner | undefined;
  readonly budgetDegrade?: { readonly shouldDegrade: boolean; readonly spentUsd?: number; readonly limitUsd?: number } | undefined;
}

/** 组装可注入的 parts（假 agent / 端口，不触网）。 */
const partsOf = (options: PartsOptions): AttestKernelParts => {
  const built = ConfigFactory.build({
    workspaceRoot: options.workspaceRoot,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: emptyTools,
  });
  const config = { ...built, ...options.config };
  const events = { name: 'fake-events', emit: () => undefined };
  const agent = {
    runTask: async (prompt: string, _images?: unknown, _files?: unknown, sessionId?: string) => ({
      sessionId: sessionId ?? 'sid-1',
      finalText: prompt,
    }),
    resume: async (sessionId: string, prompt: string) => ({ sessionId, finalText: prompt }),
    fork: async (_source: string, prompt: string) => ({ sessionId: 'sid-fork', finalText: prompt }),
    cancelCurrentRun: () => undefined,
    classifyInterjection: async () => undefined,
    eventsOf: async () => options.events,
    runningSessionIds: () => ['sid-1'],
    reservedSessionIds: () => [],
  };
  const runtime = {
    config,
    model: config.model,
    storage: config.storage,
    events,
    approvals: { name: 'auto' },
    sandbox: { name: 'sandbox-200d' },
    tools: { list: () => [] },
    longTermMemory: undefined,
    embedding: undefined,
    evolution: undefined,
    native: undefined,
    ...(options.budgetDegrade === undefined ? {} : { budgetDegrade: options.budgetDegrade }),
  };
  return {
    workspaceRoot: options.workspaceRoot,
    config,
    runtime,
    agent,
    model: config.model,
    storage: config.storage,
    events,
    ...(options.signer === undefined ? {} : { certificateSigner: options.signer }),
    ...(options.receipts === undefined ? {} : { receipts: options.receipts }),
  } as unknown as AttestKernelParts;
};

/** 假回执句柄（链导出内容可注入）。 */
const receiptsOf = (chain: readonly ActionReceipt[], flushError?: Error): AttestKernelParts['receipts'] =>
  ({
    issuerId: 'issuer-200d',
    signed: true,
    anchored: false,
    persisted: false,
    certificates: false,
    chain: {
      length: () => chain.length,
      export: () => chain,
      tailHash: () => 'f'.repeat(64),
    },
    flush: async () => {
      if (flushError !== undefined) throw flushError;
    },
    pack: () => ({ issuerId: 'issuer-200d', exportedAt: '', receipts: [] }),
    signSummary: async () => ({ issuerId: 'issuer-200d', count: chain.length, tailHash: 'f'.repeat(64) }),
    trustStore: () => ({}),
    exportBundle: async () => ({ packPath: '', trustPath: '' }),
  }) as unknown as AttestKernelParts['receipts'];

test('AttestKernel.capabilities：RBAC / 自验证 / 校准放行 / principal 在位时如实投影', () => {
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: rootOf(),
      events: [],
      config: {
        rbac: { enabled: true, role: 'admin' },
        selfVerify: { enabled: true },
        calibratedApproval: { observe: async () => undefined },
      },
    }),
  );
  const capabilities = kernel.capabilities();
  assert.equal(capabilities.securityPosture.rbac, true);
  assert.equal(capabilities.securityPosture.selfVerify, true);
  assert.equal(capabilities.securityPosture.calibratedAutonomy, 'on');
});

test('AttestKernel.certificate：有签名器但无回执句柄时照常签发（flush 缺席分支）', async () => {
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: rootOf(),
      events: [eventOf('e1', 'user', 'sid-1', '2026-01-01T00:00:01.000Z', { text: 'hi' })],
      signer: signerOf(),
    }),
  );
  const signed = await kernel.certificate('sid-1');
  assert.equal(typeof signed.signature, 'object');
});

test('AttestKernel.certificate：回执句柄在位时先落链再签发（flush 出席分支）', async () => {
  let flushed = 0;
  const receipts = receiptsOf([]);
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: rootOf(),
      events: [eventOf('e1', 'user', 'sid-1', '2026-01-01T00:00:01.000Z', { text: 'hi' })],
      signer: signerOf(),
      receipts: {
        ...(receipts as unknown as Record<string, unknown>),
        flush: async () => {
          flushed += 1;
        },
      } as unknown as AttestKernelParts['receipts'],
    }),
  );
  await kernel.certificate('sid-1');
  assert.equal(flushed, 1, '签发前必须落链');
});

test('AttestKernel.diagnostics：预算快照的剩余额度由 spent/limit 推导（缺一即未知）', () => {
  const withBoth = new AttestKernel(
    partsOf({
      workspaceRoot: rootOf(),
      events: [],
      budgetDegrade: { shouldDegrade: true, spentUsd: 3, limitUsd: 10 },
    }),
  );
  const budget = withBoth.diagnostics().sections.find((section) => section.name === 'budget');
  assert.equal((budget?.detail as { remainingUsd?: number } | undefined)?.remainingUsd, 7);

  const spentOnly = new AttestKernel(
    partsOf({
      workspaceRoot: rootOf(),
      events: [],
      budgetDegrade: { shouldDegrade: false, spentUsd: 3 },
    }),
  );
  const unknown = spentOnly.diagnostics().sections.find((section) => section.name === 'budget');
  assert.equal(
    (unknown?.detail as { remainingUsd?: number } | undefined)?.remainingUsd,
    undefined,
    '缺硬预算上限 ⇒ 剩余额度如实未知',
  );
});

test('AttestKernel.exportAat：identity 在位 ⇒ runtimeId + L1 信任级，principal 透传', async () => {
  const root = rootOf();
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: root,
      events: [eventOf('e1', 'user', 'sid-1', '2026-01-01T00:00:01.000Z', { text: 'hi' })],
      config: {
        identity: { runtimeId: () => 'urn:agent:cov-200d' },
        auditPrincipal: 'user:cov-200d',
      },
    }),
  );
  const bundle = await kernel.exportAat('sid-1', join(root, 'aat'));
  assert.equal(bundle.verdict.ok, true);
  assert.equal(bundle.records[0]?.agentId, 'urn:agent:cov-200d');
  assert.equal(bundle.records[0]?.trustLevel, 'L1');
  assert.equal(bundle.records[0]?.principal, 'user:cov-200d');
  assert.ok(existsSync(bundle.aatPath));
});

test('AttestKernel.exportAat：记录链时序回退 ⇒ AAT 复核失败即拒绝导出', async () => {
  const root = rootOf();
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: root,
      events: [
        eventOf('m1', 'session_meta', 'sid-1', '2026-01-01T00:00:09.000Z', { workspace: root }),
        eventOf('m2', 'session_meta', 'sid-1', '2026-01-01T00:00:01.000Z', { workspace: root }),
      ],
    }),
  );
  await assert.rejects(
    kernel.exportAat('sid-1', join(root, 'aat-bad')),
    /AAT 复核失败/u,
  );
  assert.equal(existsSync(join(root, 'aat-bad')), false, '坏证据不落盘');
});

test('AttestKernel.exportDisclosurePack：回执链含他会话回执 ⇒ 不绑定链前缀', async () => {
  const root = rootOf();
  const foreign = [
    { payload: { sessionId: 'sid-other' }, signature: null, anchors: [] },
  ] as unknown as readonly ActionReceipt[];
  const kernel = new AttestKernel(
    partsOf({
      workspaceRoot: root,
      events: [eventOf('e1', 'user', 'sid-1', '2026-01-01T00:00:01.000Z', { text: 'hi' })],
      receipts: receiptsOf(foreign),
      signer: signerOf(),
    }),
  );
  const pack = await kernel.exportDisclosurePack([{ sessionId: 'sid-1', indices: [0] }], join(root, 'disc'));
  assert.equal(typeof pack.digest, 'string');
  assert.ok(existsSync(pack.packPath));
  assert.ok(existsSync(pack.trustPath));
});

test('KernelSentinel：遥测链破损且 brokenAt/reason 缺省 ⇒ 可读占位而非 undefined', () => {
  const fakeKernel = {
    receipts: undefined,
    telemetry: { verify: () => ({ state: 'broken', ok: false, legacy: false, chainFieldsMissing: true, count: 2 }) },
    config: { costBudgetUsd: undefined, pluginStack: undefined, semanticRecall: undefined },
    agent: { runningSessionIds: () => [], reservedSessionIds: () => [] },
    runtime: { sandbox: { name: 'none' }, embedding: undefined },
  };
  const sentinel = new KernelSentinel({ kernel: fakeKernel as unknown as AttestKernelType });
  const telemetry = sentinel.report().sections.find((section) => section.name === 'telemetry');
  assert.equal(telemetry?.status, 'degraded');
  assert.equal(telemetry?.problems[0]?.code, 'TELEMETRY_CHAIN_BROKEN');
  assert.match(telemetry?.problems[0]?.detail ?? '', /state=broken brokenAt=\? reason=$/u);
});

test('KernelSentinel：不可校验（旧格式/链字段被整体剥除）必须降级，不得读成健康', () => {
  // R4/p01-3：旧实现把 `ok:null` 读成绿——删掉每行 seq/prev/hash 即可把篡改降级成「不可校验」。
  const fakeKernel = {
    receipts: undefined,
    telemetry: {
      verify: () => ({
        state: 'unverifiable',
        ok: false,
        legacy: true,
        chainFieldsMissing: false,
        count: 7,
        reason: '旧格式日志：整份文件没有链字段，无法校验（非篡改，但也**不是**完整）',
      }),
    },
    config: { costBudgetUsd: undefined, pluginStack: undefined, semanticRecall: undefined },
    agent: { runningSessionIds: () => [], reservedSessionIds: () => [] },
    runtime: { sandbox: { name: 'none' }, embedding: undefined },
  };
  const sentinel = new KernelSentinel({ kernel: fakeKernel as unknown as AttestKernelType });
  const telemetry = sentinel.report().sections.find((section) => section.name === 'telemetry');
  assert.equal(telemetry?.status, 'degraded', '不可校验不是健康');
  assert.equal(telemetry?.problems[0]?.code, 'TELEMETRY_CHAIN_UNVERIFIABLE');
  assert.match(telemetry?.problems[0]?.detail ?? '', /legacy=true count=7/u);
});

test('ModelShortcutResolver：空快捷串 / 未知厂商一律 fail-closed 并列出可用厂商', () => {
  assert.throws(() => ModelShortcutResolver.resolve('  '), /model 快捷串为空/u);
  assert.throws(() => ModelShortcutResolver.resolve('no-such-provider'), /不存在——可用厂商/u);
});
