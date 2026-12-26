/**
 * 阶段 1 步骤 4：组合根快照装配判据——ConfigComposer 在启动期成为已迁字段的唯一解析 owner，
 * 冻结快照写回散点字段后，装配器经 legacy projection 读到同一结果；非法值 fail-closed。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ErrorCode } from '../../../src/contracts/errors/attestError.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';
import { REASONING_POLICY_ENV } from '../../../src/contracts/ports/model/reasoningEffort.ts';
import { MemoryStorage } from '../../../src/kernel/adapters/storage/memoryStorage.ts';
import { AgentLimits } from '../../../src/kernel/core/agentLimits.ts';
import { ConfigFactory } from '../../../src/kernel/config/configFactory.ts';
import { MANIFEST_SLICES } from '../../../src/kernel/composition/moduleManifest.ts';
import { toolExecutionSlice } from '../../../src/kernel/config/slices/toolExecutionSlice.ts';
import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { CostBudgetProjection } from '../../../src/kernel/config/slices/costBudgetProjection.ts';
import { ModelAccessProjection } from '../../../src/kernel/config/slices/modelAccessProjection.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';

test('HTTP 与 preview 限额逐项读取环境值，显式配置优先，非法上限在启动时拒绝', () => {
  const input = { workspaceRoot: '/tmp' } as AttestConfig;
  const env = {
    ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS: '101',
    ATTESTKERN_HTTP_REQUEST_TIMEOUT_MS: '102',
    ATTESTKERN_HTTP_MAX_BODY_BYTES: '2048',
    ATTESTKERN_HTTP_STATIC_CACHE_MAX_ENTRIES: '103',
    ATTESTKERN_HTTP_STATIC_CACHE_MAX_BYTES: '4096',
    ATTESTKERN_PREVIEW_HEADERS_TIMEOUT_MS: '104',
    ATTESTKERN_PREVIEW_REQUEST_TIMEOUT_MS: '105',
    ATTESTKERN_PREVIEW_MAX_CONNECTIONS: '106',
  };
  const { http, preview } = ConfigSnapshotComposer.compose(input, env).limits;
  assert.equal(http.headersTimeoutMs, 101);
  assert.equal(http.requestTimeoutMs, 102);
  assert.equal(http.maxBodyBytes, 2048);
  assert.equal(http.staticCacheMaxEntries, 103);
  assert.equal(http.staticCacheMaxBytes, 4096);
  assert.equal(preview.headersTimeoutMs, 104);
  assert.equal(preview.requestTimeoutMs, 105);
  assert.equal(preview.maxConnections, 106);
  const limits = { http: { maxBodyBytes: 1024 }, preview: { maxConnections: 1 } };
  const explicit = ConfigSnapshotComposer.compose({ ...input, limits }, env).limits;
  assert.equal(explicit.http.maxBodyBytes, 1024);
  assert.equal(explicit.preview.maxConnections, 1);
  for (const key of Object.keys(env)) {
    for (const invalid of ['0', '1073741825']) {
      assert.throws(() => ConfigSnapshotComposer.compose(input, { [key]: invalid }), {
        code: ErrorCode.INVALID_ARGUMENT,
      });
    }
  }
});

test('快照装配：缺省配置下写回不改变任何散点字段（未配置=走默认，默认值仍唯一在 schema）', () => {
  const input = { workspaceRoot: '/tmp' };
  const applied = ConfigSnapshotComposer.apply(input as AttestConfig);
  assert.deepEqual(applied, input);
  assert.equal(applied.modelRetry, undefined);
  assert.equal(applied.costBudgetUsd, undefined);
});

test('快照装配：显式值写回的是 composer 已解析值，与装配器 projection 读到的结果一致', () => {
  const input = {
    workspaceRoot: '/tmp',
    modelRetry: false,
    modelRetryMaxAttempts: 5,
    modelCircuitBreakerThreshold: 7,
    costBudgetUsd: 2,
    costBudgetSoftRatio: 0.5,
    costBudgetOnExceed: 'warn',
  };
  const asConfig = input as AttestConfig;
  const applied = ConfigSnapshotComposer.apply(asConfig);
  // 单独解析作为对照，核对旧字段投影。
  assert.equal(applied.modelRetry, ModelAccessProjection.of(asConfig).retryEnabled);
  assert.equal(applied.modelRetryMaxAttempts, ModelAccessProjection.of(asConfig).maxAttempts);
  assert.equal(applied.modelCircuitBreakerThreshold, ModelAccessProjection.of(asConfig).failureThreshold);
  assert.equal(applied.costBudgetUsd, CostBudgetProjection.of(asConfig).costBudgetUsd);
  assert.equal(applied.costBudgetSoftRatio, CostBudgetProjection.of(asConfig).costBudgetSoftRatio);
  assert.equal(applied.costBudgetOnExceed, CostBudgetProjection.of(asConfig).costBudgetOnExceed);
  // 未显式配置的字段不被凭空写入
  assert.equal(applied.modelRetryBaseDelayMs, undefined);
  assert.equal(applied.turnCostEnvelopeUsd, undefined);
});

test('快照装配：costBudgetUsd<=0 的历史语义保留（投影为 undefined，写回覆盖原值）', () => {
  const input = { workspaceRoot: '/tmp', costBudgetUsd: -1 };
  const applied = ConfigSnapshotComposer.apply(input as AttestConfig);
  assert.equal(applied.costBudgetUsd, undefined);
  assert.equal(CostBudgetProjection.of(applied).costBudgetUsd, undefined);
});

test('快照装配：非法切片值在启动期 fail-closed（先于任何端口装配）', () => {
  assert.throws(
    () => ConfigSnapshotComposer.apply({ workspaceRoot: '/tmp', costBudgetSoftRatio: 5 } as AttestConfig),
    (error: unknown) => error instanceof Error && /costBudget|softRatio|切片/.test(error.message),
  );
  assert.throws(
    () => ConfigSnapshotComposer.apply({ workspaceRoot: '/tmp', modelRetryMaxAttempts: 0 } as AttestConfig),
    (error: unknown) => error instanceof Error && /modelAccess|maxAttempts|切片/.test(error.message),
  );
});

test('快照装配：写回后重复应用幂等（同输入同字节）', () => {
  const input = {
    workspaceRoot: '/tmp',
    modelRetryMaxAttempts: 4,
    costBudgetUsd: 3,
  };
  const once = ConfigSnapshotComposer.apply(input as AttestConfig);
  const twice = ConfigSnapshotComposer.apply(once);
  assert.deepEqual(twice, once);
});

test('工具输出限制只在启动时解析，缺省与显式零值可区分，拒绝非法字节数', () => {
  const config: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  const defaults = ConfigSnapshotComposer.compose(config, {});
  assert.equal(defaults.execution.spillMaxInlineBytes, 16_384);
  assert.equal(defaults.execution.spillPreviewBytes, 2048);
  assert.equal(defaults.legacy.spillMaxInlineBytes, undefined);
  assert.equal(defaults.legacy.spillPreviewBytes, undefined);
  const explicit = ConfigSnapshotComposer.compose({ ...config, spillMaxInlineBytes: 0, spillPreviewBytes: 0 }, {});
  assert.equal(explicit.execution.spillMaxInlineBytes, 0);
  assert.equal(explicit.execution.spillPreviewBytes, 0);
  assert.ok(Object.isFrozen(explicit.execution));
  assert.equal(toolExecutionSlice.parse({ spillPreviewBytes: 24_000 }).spillPreviewBytes, 24_000);
  assert.equal(toolExecutionSlice.tryParse({ spillPreviewBytes: '1' }), undefined);
  assert.equal(toolExecutionSlice.tryParse({ spillPreview: 1 }), undefined);
  for (const bytes of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    for (const field of ['spillMaxInlineBytes', 'spillPreviewBytes']) {
      assert.throws(() => ConfigFactory.build({ ...config, [field]: bytes }), {
        code: ErrorCode.CONFIG_ERROR, message: new RegExp(field),
      });
    }
  }
  assert.throws(() => ConfigFactory.build({ ...config, spillPreviewBytes: 24_001 }), /spillPreviewBytes/);
});

test('各域启动策略只向装配层提供默认值，保留显式的零、关闭和覆盖项', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  const defaults = ConfigSnapshotComposer.compose(input, {});
  assert.deepEqual(defaults.agentLimits, {
    goalMaxIterations: 10, subagentConcurrency: 16, subagentMaxDepth: 2, subagentMaxSteps: 200,
  });
  assert.deepEqual(defaults.spillStorage, { spillAdapter: 'file', spillMaxFiles: 512 });
  assert.deepEqual(defaults.memoryConsolidation, { memoryConsolidate: false, memoryConsolidateMaxFacts: 8 });
  assert.equal(defaults.execution.turnDiff, true);
  assert.equal(defaults.legacy.memoryConsolidate, undefined);
  assert.equal(defaults.legacy.subagentMaxDepth, undefined);
  assert.equal(defaults.legacy.spillAdapter, undefined);
  const agentLimits = { goalMaxIterations: 3, subagentConcurrency: 1, subagentMaxDepth: 0, subagentMaxSteps: 0 };
  const spillStorage = { spillAdapter: 'memory', spillMaxFiles: 0 } as const;
  const memoryConsolidation = { memoryConsolidate: true, memoryConsolidateMaxFacts: 0 };
  const explicit = ConfigSnapshotComposer.compose({
    ...input, ...agentLimits, ...spillStorage, ...memoryConsolidation, turnDiff: false,
  }, {});
  assert.deepEqual(explicit.agentLimits, agentLimits);
  assert.deepEqual(explicit.spillStorage, spillStorage);
  assert.deepEqual(explicit.memoryConsolidation, memoryConsolidation);
  assert.equal(explicit.execution.turnDiff, false);
  for (const policy of [explicit.agentLimits, explicit.spillStorage, explicit.memoryConsolidation]) {
    assert.ok(Object.isFrozen(policy));
  }
});

test('上下文、审批、审计策略保留缺省值，显式关闭优先于环境开关', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  const env = { [ENV.approvalSuspend]: '1', [ENV.nativeTokenAccounting]: 'true' };
  const defaults = ConfigSnapshotComposer.compose(input, env);
  assert.equal(defaults.startup.approvalSuspend, true);
  assert.equal(defaults.startup.nativeTokenAccounting, true);
  const contextSettings = {
    compactionMaxTokens: 0, compactionKeepRecent: 0, compactionDeterministicShrink: false,
    nativeTokenAccounting: false, longTermMemoryGovernance: false, longTermMemoryEncryption: false,
    memoryIncludeToolOutput: true,
  };
  const approvalPolicy = { approvalSuspend: false, approvalCache: true, approvalCacheMaxEntries: 1, planMode: true };
  const auditPolicy = { auditRecords: false, effectJournal: false };
  const explicit = ConfigSnapshotComposer.compose({ ...input, ...contextSettings, ...approvalPolicy, ...auditPolicy }, env);
  assert.equal(explicit.startup.approvalSuspend, false);
  assert.equal(explicit.startup.nativeTokenAccounting, false);
  for (const [id, values] of Object.entries({ contextSettings, approvalPolicy, auditPolicy })) {
    const slice = MANIFEST_SLICES.find(candidate => candidate.id === id);
    assert.ok(slice);
    assert.equal(slice.tryParse({ typo: true }), undefined);
    assert.deepEqual(defaults.startup.slices?.[id], {});
    assert.deepEqual(explicit.startup.slices?.[id], values);
    assert.ok(Object.isFrozen(explicit.startup.slices?.[id]));
    for (const [key, value] of Object.entries(values)) {
      assert.equal(Object.hasOwn(defaults.legacy, key), false);
      assert.equal(Reflect.get(explicit.legacy, key), value);
    }
  }
});

test('上下文切片保留显式关闭，规范化记忆作用域并隔离宿主随后修改的嵌套值', () => {
  const contextPolicy = { degradeLadder: { shapersAggressive: true, compactionForce: false }, cacheGuard: { hitRateFloor: 0.4 } };
  const retrievalContext = { mode: 'bm25', maxSnippets: 2, maxTokens: 77, rewriter: 'model', rerank: 'off' } as const;
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
    contextPolicy, retrievalContext, longTermMemoryScope: '  team  ', semanticRecall: { mode: 'off' },
  };
  const { legacy, startup } = ConfigSnapshotComposer.compose(input, { [ENV.semanticRecall]: '1' });
  assert.deepEqual(startup.slices?.contextSettings, {
    contextPolicy, retrievalContext, longTermMemoryScope: 'team', semanticRecall: { mode: 'off' },
  });
  assert.equal(legacy.longTermMemoryScope, 'team');
  assert.deepEqual(startup.retrievalContextPolicy, retrievalContext);
  assert.ok(Object.isFrozen(startup.slices?.contextSettings));
  contextPolicy.degradeLadder.compactionForce = true;
  contextPolicy.cacheGuard.hitRateFloor = 0.9;
  assert.equal(startup.contextPolicy.degradeLadder.compactionForce, false);
  assert.equal(startup.contextPolicy.cacheGuard.hitRateFloor, 0.4);
  assert.equal(legacy.contextPolicy?.cacheGuard?.hitRateFloor, 0.4);
  assert.ok(Object.isFrozen(legacy.contextPolicy?.cacheGuard));
});

test('上下文切片在生成快照前拒绝非法输入，不能静默回落到默认值', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  for (const [field, value] of [
    ['longTermMemoryScope', '  '], ['longTermMemoryScope', 1],
    ['contextPolicy', { cacheGuard: { hitRateFloor: 0 } }], ['contextPolicy', { cacheGuard: { hitRateFloor: 1 } }],
    ['contextPolicy', { degradeLadder: { compactionForce: 'true' } }], ['contextPolicy', { cacheGuard: { typo: 1 } }],
    ['retrievalContext', { mode: 'other' }], ['retrievalContext', { maxSnippets: 0 }],
    ['retrievalContext', { maxTokens: Number.MAX_SAFE_INTEGER + 1 }], ['retrievalContext', { rerank: 'on' }],
    ['semanticRecall', { mode: 'auto' }], ['semanticRecall', { enabled: true }],
  ] as const) {
    assert.throws(() => ConfigSnapshotComposer.compose({ ...input, [field]: value }, {}), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp('config[.]' + field),
    });
  }
});

test('主任务步数和回合预算相互独立，零预算仍采用环境硬限', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 0, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  const env = { [ENV.turnTokenBudget]: '100', [ENV.maxSteps]: '11' };
  for (const [budget, expected] of [[0, 100], [50, 50]] as const) {
    const snapshot = ConfigSnapshotComposer.compose({ ...input, turnTokenBudget: budget }, env);
    assert.deepEqual(snapshot.turnLimits, { maxSteps: 0, turnTokenBudget: budget });
    assert.ok(Object.isFrozen(snapshot.turnLimits));
    assert.equal(AgentLimits.tokenBudget(snapshot.turnLimits.turnTokenBudget, snapshot.startup.flags), expected);
    assert.equal(AgentLimits.softTokenBudget(snapshot.turnLimits.turnTokenBudget, snapshot.startup.flags), expected * 0.8);
  }
  const defaults = ConfigSnapshotComposer.compose(input, {});
  assert.deepEqual(defaults.turnLimits, { maxSteps: 0 });
  assert.equal(AgentLimits.tokenBudget(defaults.turnLimits.turnTokenBudget, defaults.startup.flags), 0);
});

test('原生工具和工作区技能仅接受显式开关，未提供时保留缺省', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  const defaults = ConfigSnapshotComposer.compose(input, {});
  assert.equal(defaults.execution.native, undefined);
  assert.deepEqual(defaults.startup.slices?.workspaceSkills, {});
  const inherited = { ...input };
  Object.setPrototypeOf(inherited, { native: true, allowWorkspaceSkills: true });
  const isolated = ConfigSnapshotComposer.compose(inherited, {});
  assert.equal(isolated.execution.native, undefined);
  assert.equal(isolated.legacy.allowWorkspaceSkills, undefined);
  for (const enabled of [true, false]) {
    const config = { ...input, native: enabled, allowWorkspaceSkills: !enabled };
    const snapshot = ConfigSnapshotComposer.compose(config, {});
    assert.equal(snapshot.execution.native, enabled);
    assert.ok(Object.isFrozen(snapshot.execution));
    assert.deepEqual(snapshot.startup.slices?.workspaceSkills, { allowWorkspaceSkills: !enabled });
    assert.ok(Object.isFrozen(snapshot.startup.slices?.workspaceSkills));
    assert.equal(snapshot.legacy.allowWorkspaceSkills, !enabled);
  }
  for (const id of ['turnLimits', 'workspaceSkills', 'toolExecution']) {
    const slice = MANIFEST_SLICES.find(candidate => candidate.id === id);
    assert.ok(slice);
    assert.equal(slice.tryParse({ typo: 1 }), undefined);
  }
});

test('启动时拒绝错误的主任务、子任务、工具与记忆配置，包括未开启功能的非法上限', () => {
  const input: AttestConfig = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  for (const [field, value] of [
    ['maxSteps', -1], ['maxSteps', 1.5], ['maxSteps', Number.MAX_SAFE_INTEGER + 1],
    ['turnTokenBudget', -1], ['turnTokenBudget', 0.5], ['turnTokenBudget', Number.MAX_SAFE_INTEGER + 1],
    ['native', 'false'], ['allowWorkspaceSkills', 1],
    ['subagentMaxDepth', -1], ['subagentMaxSteps', 0.5], ['subagentConcurrency', 0],
    ['goalMaxIterations', 0], ['spillMaxFiles', Number.MAX_SAFE_INTEGER + 1], ['spillAdapter', 'disk'],
    ['memoryConsolidate', 'true'], ['memoryConsolidateMaxFacts', -1], ['turnDiff', 0],
    ['compactionMaxTokens', -1], ['compactionKeepRecent', Number.MAX_SAFE_INTEGER + 1],
    ['compactionDeterministicShrink', 'true'], ['nativeTokenAccounting', 1], ['longTermMemoryGovernance', 0],
    ['longTermMemoryEncryption', 'false'], ['memoryIncludeToolOutput', 1], ['approvalCacheMaxEntries', 0],
    ['approvalCache', 'true'], ['approvalSuspend', 'false'], ['planMode', 1], ['auditRecords', 0], ['effectJournal', 1],
  ] as const) {
    assert.throws(() => ConfigFactory.build({ ...input, [field]: value }), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp(field),
    });
  }
  for (const slice of MANIFEST_SLICES.filter(s => ['agentLimits', 'spillStorage', 'memoryConsolidation'].includes(s.id))) {
    assert.equal(slice.tryParse({ typo: 1 }), undefined);
  }
});

test('各域切片已登记，工具超时保留 0 关闭，拒绝无效定时器与未知键', () => {
  const ids = MANIFEST_SLICES.map((slice) => slice.id);
  for (const id of ['limits', 'toolExecution', 'runtimePolicy', 'repoMapCache', 'costBudget', 'modelAccess', 'agentLimits', 'spillStorage', 'memoryConsolidation']) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(toolExecutionSlice.parse({}).toolCallTimeoutMs, 600_000);
  assert.equal(toolExecutionSlice.parse({ toolCallTimeoutMs: 0 }).toolCallTimeoutMs, 0);
  assert.equal(toolExecutionSlice.tryParse({ timeoutMs: 1 }), undefined);
  for (const toolCallTimeoutMs of [-1, 0.5, 2_147_483_648, NaN]) {
    assert.throws(() => ConfigFactory.build({ toolCallTimeoutMs } as AttestConfig), /toolCallTimeoutMs/);
  }
});

test('旧配置投影隔离嵌套配置，保留注入端口的身份与可变状态', () => {
  const limits = { http: { maxConnections: 7 } };
  const fragments = ['initial'];
  const model = { name: 'probe', generate: async () => ({ text: 'ok' }) };
  const projected = ConfigSnapshotComposer.apply({
    workspaceRoot: '/tmp',
    maxSteps: 1,
    storage: new MemoryStorage(),
    limits,
    model,
    fragments,
  });
  fragments.push('changed');
  limits.http.maxConnections = 11;
  model.name = 'updated';
  assert.equal(projected.limits?.http?.maxConnections, 7);
  assert.ok(Object.isFrozen(projected) && Object.isFrozen(projected.limits?.http));
  assert.deepEqual(projected.fragments, ['initial']);
  assert.ok(Object.isFrozen(projected.fragments));
  assert.equal(projected.model, model);
  assert.equal(projected.model.name, 'updated');
});

test('启动快照拒绝拼错的安全开关和策略档位，保留各自的合法格式', () => {
  const input = {
    workspaceRoot: '/tmp', maxSteps: 1, storage: new MemoryStorage(),
    model: { name: 'probe', generate: async () => ({ text: 'ok' }) },
  };
  for (const [key, raw] of [
    [ENV.allowRemotePlugins, 'true'], [ENV.egressAllowPrivate, 'yes'],
    [ENV.sandboxStrict, ''], [ENV.intentPolicy, 'disabled'],
    [ENV.shellPolicy, 'off'], [ENV.toolExposure, 'all'],
    [ENV.memoryForgetting, 'true'], [ENV.memoryGovernance, 'false'], [ENV.embedPreload, 'yes'],
    [ENV.modelRequestTimeoutMs, 'Infinity'], [ENV.selfVerifyTimeoutMs, '0'], [ENV.selfVerifyTimeoutMs, '0.9'],
    [ENV.egressAllowPorts, '0,65536,2.5'], [ENV.browserEngine, 'unavailable'], [REASONING_POLICY_ENV, 'always'],
  ] as const) {
    assert.throws(() => ConfigSnapshotComposer.compose(input, { [key]: raw }), {
      code: ErrorCode.CONFIG_ERROR, message: new RegExp(key, 'u'),
    });
  }
  for (const shell of ['audit', 'enforce']) {
    const { startup } = ConfigSnapshotComposer.compose(input, {
      [ENV.shellPolicy]: shell, [ENV.allowRemotePlugins]: '0', [ENV.sandboxStrict]: '1',
      [ENV.toolExposure]: ' PLAN ', [ENV.intentPolicy]: 'enforce',
      [ENV.memoryForgetting]: '0', [ENV.memoryGovernance]: '1', [ENV.embedPreload]: '0',
      [ENV.modelRequestTimeoutMs]: '-1', [ENV.selfVerifyTimeoutMs]: '1.5', [ENV.egressAllowPorts]: '1,65535',
      [ENV.browserEngine]: 'playwright', [REASONING_POLICY_ENV]: ' OFF ',
    });
    assert.equal(startup.intentPolicyMode, 'enforce');
    assert.equal(startup.flags.toolExposureMode, 'plan');
  }
});
