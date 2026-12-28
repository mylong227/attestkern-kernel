import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  AttestError, AttestKernel, ErrorCode, MemoryStorage, MockModel, SilentEventPort, type AttestConfig,
} from '../../src/index.ts';

const resolveConfig = async (workspaceRoot: string, config: Partial<AttestConfig>) => {
  const kernel = await AttestKernel.create({
    workspaceRoot, config, model: new MockModel(), storage: new MemoryStorage(),
    receipts: false, telemetry: false, workbench: false,
  });
  try {
    return kernel.config;
  } finally {
    await kernel.close();
  }
};

test('非法切片在装配回执前拒绝，宿主不触发回执初始化', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'sdk-before-receipts-'));
  let reads = 0;
  try {
    for (const config of [
      { spillPreviewBytes: 24_001 }, { subagentConcurrency: 0 }, { memoryConsolidateMaxFacts: -1 },
      { maxSteps: 0.5 }, { turnTokenBudget: Number.MAX_SAFE_INTEGER + 1 },
      { compactionKeepRecent: 1.5 }, { approvalCache: false, approvalCacheMaxEntries: 0 },
      { modelRouter: { strategy: 'round-robin', entries: [] } as const },
    ]) {
      await assert.rejects(AttestKernel.create({
        workspaceRoot, config, telemetry: false,
        receipts: { sign: false, get issuerId() { reads += 1; return 'probe'; } },
      }), { code: ErrorCode.CONFIG_ERROR });
    }
    for (const telemetryInput of [{ record: () => 1 }, { dir: 5 }, { path: ' ' }, { dr: 'typo' }, []]) {
      await assert.rejects(AttestKernel.create({
        workspaceRoot, telemetry: telemetryInput as never,
        receipts: { sign: false, get issuerId() { reads += 1; return 'probe'; } },
      }), { code: ErrorCode.CONFIG_ERROR, message: /telemetry/ });
    }
    assert.equal(reads, 0);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('宿主覆盖步数时仍拒绝非法的低优先级配置，也拒绝非法的宿主步数', async () => {
  for (const [host, configured] of [[0, -1], [1, 1.5], [Number.MAX_SAFE_INTEGER + 1, 0]] as const) {
    await assert.rejects(AttestKernel.create({
      maxSteps: host, config: { maxSteps: configured }, receipts: false, telemetry: false, workbench: false,
    }), { code: ErrorCode.CONFIG_ERROR, message: /maxSteps/ });
  }
});

test('SDK 保留布尔防护开关和显式档位，启动后宿主修改阈值不改变快照', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-guard-'));
  try {
    for (const mode of [false, true, 'shadow', 'enforce'] as const) {
      const limits = { external: 1, file: 2 };
      const config = await resolveConfig(root, {
        promptInjectionGuard: mode, promptInjectionGuardThresholds: limits,
        routePricing: { free: { inputPer1M: 0, outputPer1M: 0, cachedInputPer1M: 0 } },
        goalMaxIterations: 1, events: new SilentEventPort(),
      });
      limits.external = 99;
      assert.equal(config.promptInjectionGuard, mode);
      assert.deepEqual(config.promptInjectionGuardThresholds, { external: 1, file: 2 });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SDK 出站配置允许注入回调并保留合法端口边界，拒绝错键、错误回调及越界端口', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-egress-'));
  try {
    const lookup = async () => ['192.0.2.1'];
    const onEgress = () => undefined;
    const egress = { allowedHosts: ['service.test'], allowedPorts: [1, 65535], lookup, onEgress };
    const config = await resolveConfig(root, { ssrfPolicy: { networkEgress: egress } });
    const resolved = config.ssrfPolicy?.networkEgress;
    assert.equal(resolved?.lookup, lookup);
    assert.equal(resolved?.onEgress, onEgress);
    assert.deepEqual(resolved?.allowedPorts, [1, 65535]);

    for (const override of [
      { onEgress: 'log' }, { lookup: false }, { allowedPort: 443 },
      { allowedPorts: [443, 0] }, { allowedPorts: [65536] },
      { mode: 'proxy' }, { mode: 'proxy', proxyPort: 0 }, { mode: 'proxy', proxyPort: 65536 },
    ]) {
      // 模拟 JavaScript 宿主绕过编译期类型后提交的配置。
      const input = { ssrfPolicy: { networkEgress: { ...egress, ...override } } } as Partial<AttestConfig>;
      await assert.rejects(resolveConfig(root, input), (error) =>
        error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR && error.message.includes('networkEgress'),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('SDK 在启动时指出不合法的防护阈值、计数和单价，拒绝隐式回退', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-reject-'));
  try {
    const invalid: ReadonlyArray<readonly [keyof AttestConfig, unknown]> = [
      ['promptInjectionGuard', 'disabled'],
      ['promptInjectionGuardThresholds', []],
      ['promptInjectionGuardThresholds', { external: 1, unlisted: 2 }],
      ['promptInjectionGuardThresholds', { local: 0 }],
      ['promptInjectionGuardThresholds', { memory: 1.5 }],
      ['promptInjectionGuardThresholds', { unknown: Number.MAX_SAFE_INTEGER + 1 }],
      ['goalMaxIterations', 0],
      ['subagentConcurrency', 0],
      ['subagentMaxDepth', -1],
      ['subagentMaxSteps', 1.5],
      ['turnDiff', 'false'],
      ['spillAdapter', 'disk'],
      ['spillMaxFiles', -1],
      ['memoryConsolidate', 1],
      ['memoryConsolidateMaxFacts', -1],
      ['turnTokenBudget', -1], ['native', 'true'], ['allowWorkspaceSkills', 'false'],
      ['approvalSuspend', 'false'], ['approvalCacheMaxEntries', -1], ['planMode', 0],
      ['auditRecords', 'false'], ['effectJournal', 0], ['compactionMaxTokens', 1.5],
      ['longTermMemoryEncryption', 0], ['nativeTokenAccounting', 'true'],
      ['longTermMemoryScope', ' '], ['contextPolicy', { cacheGuard: { hitRateFloor: 1 } }],
      ['retrievalContext', { mode: 'off', maxTokens: 0 }], ['semanticRecall', { mode: 'auto' }],
      ['plugin', { enabled: false, permissions: ['fs.everything'] }],
      ['evolutionRlvr', { samplesPerPrompt: 0 }], ['capability', { isolationDefaults: { isolation: 'unknown' } }],
      ['deferredTools', [42]], ['toolCache', { enabled: false, maxEntries: 0 }],
      ['decisionEngine', { mode: 'off', timeoutMs: -1 }], ['media', { maxFrames: '8' }],
      ['selfVerify', { enabled: true, timeoutMs: 0.1 }],
      ['selfVerify', { enabled: false, timeotMs: 0 }],
      ['permission', { rules: [{ decision: ['allow'], toolName: 'read' }] }],
      ['calibratedAutonomy', { enabled: false, alpha: { privilegedActuate: 0 } }],
      ['rbac', { enabled: true }], ['capflow', { mode: 'off', policyPath: ' ' }],
      ['reasoning', 'typo'], ['modelRouter', { strategy: 'by-role' }],
      ['runtimeTelemetry', { record: () => 1 }], ['runtimeTelemetry', false],
      ['routePricing', { bad: { inputPer1M: -1, outputPer1M: 1 } }],
      ['routePricing', { bad: { inputPer1M: 0, outputPer1M: '1' } }],
      ['routePricing', { bad: { inputPer1M: 0, outputPer1M: 1, cachedInputPer1M: -1 } }],
    ];
    for (const [key, value] of invalid) {
      await assert.rejects(resolveConfig(root, { [key]: value }), (error) =>
        error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR && error.message.includes('config.' + key),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
