import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BOOLEAN_FIELDS, ENUM_VALUES, STRING_FIELDS } from '../../../src/kernel/config/configFieldSpecs.ts';
import { ConfigFieldGuard } from '../../../src/kernel/config/configError/configFieldGuard.ts';
import { ConfigError } from '../../../src/contracts/errors/configError.ts';
import { toolSettingsSlice } from '../../../src/kernel/config/slices/toolSettingsSlice.ts';
import { extensionSettingsSlice } from '../../../src/kernel/config/slices/extensionSettingsSlice.ts';
import { contextSettingsSlice } from '../../../src/kernel/config/slices/contextSettingsSlice.ts';
import { accessPolicySlice } from '../../../src/kernel/config/slices/accessPolicySlice.ts';
import { SLICE_OWNED_FILE_KEYS } from '../../../src/kernel/config/configError/configSliceFieldGuard.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';
import type { FileConfig } from '../../../src/kernel/config/configFile.ts';
import { turnLimitsSlice } from '../../../src/kernel/config/slices/turnLimitsSlice.ts';
import { costBudgetSlice } from '../../../src/kernel/config/slices/costBudgetSlice.ts';
import { CONFIG_FILE_GROUPS } from '../../../src/kernel/config/configFileCodec.ts';
import { runtimeLimits } from '../../../src/kernel/util/runtimeLimits.ts';
import { modelAccessSlice } from '../../../src/kernel/config/slices/modelAccessSlice.ts';
import { modelRoutingSlice } from '../../../src/kernel/config/slices/modelRoutingSlice.ts';

const asConfig = (raw: Record<string, unknown>): FileConfig => raw as unknown as FileConfig;

test('已迁字段集合由 slice 的 fileKeys 派生，未硬编码第二份清单', () => {
  for (const key of [
    ...modelAccessSlice.fileKeys, ...modelRoutingSlice.fileKeys, ...costBudgetSlice.fileKeys, ...turnLimitsSlice.fileKeys,
    ...runtimeLimits.slice.fileKeys, ...accessPolicySlice.fileKeys, ...contextSettingsSlice.fileKeys,
    ...extensionSettingsSlice.fileKeys, ...toolSettingsSlice.fileKeys,
  ]) {
    assert.ok(SLICE_OWNED_FILE_KEYS.has(key), `应包含 ${key}`);
    const grouped: readonly string[] = Object.values(CONFIG_FILE_GROUPS).flat();
    assert.equal(grouped.filter((field) => field === key).length, 1, `${key} 必须恰好属于一个文件分组`);
  }
  assert.ok(SLICE_OWNED_FILE_KEYS.has('costBudgetSoftRatio'));
  assert.ok(SLICE_OWNED_FILE_KEYS.has('modelCircuitBreakerThreshold'));
  assert.ok(SLICE_OWNED_FILE_KEYS.has('maxSteps'));
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('routePricing'));
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('runtimeTelemetry'));
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('deferredTools'), '延迟工具清单只能由宿主提供');
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('longTermMemoryScope'), '记忆作用域只能由宿主提供');
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('approval'), '未迁字段不得被误纳入');
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('turnTokenBudget'), 'SDK 独有字段不得进入文件层');
});

test('文件层委托：已迁数值字段非法时拒绝配置', () => {
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ costBudgetSoftRatio: 1.5 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('(0,1]'),
  );
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ costBudgetUsd: 0 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('costBudgetUsd'),
  );
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ modelCircuitBreakerThreshold: 0 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('failureThreshold'),
  );
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ turnCostEnvelopeUsd: -1 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('turnCostEnvelopeUsd'),
  );
});

test('文件层委托：枚举已迁字段由 schema 判定，旧枚举表不再重复', () => {
  assert.throws(
    () => ConfigFieldGuard.validateEnumFields(asConfig({ costBudgetOnExceed: 'ignore' })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('costBudgetOnExceed'),
  );
  // 未迁枚举仍由旧表判定（证明委托未吞掉 legacy 分支）。
  assert.throws(
    () => ConfigFieldGuard.validateEnumFields(asConfig({ approval: 'nope' })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('approval'),
  );
});

test('已迁字段的合法覆盖仍通过文件层完整校验', () => {
  assert.doesNotThrow(() =>
    ConfigValidation.validateConfig(
      asConfig({
        costBudgetUsd: 5,
        turnCostEnvelopeUsd: 2,
        costBudgetSoftRatio: 0.5,
        costBudgetOnExceed: 'warn',
        modelRetryMaxAttempts: 4,
        modelCircuitBreakerThreshold: 7,
        modelCircuitBreakerOpenMs: 9_000,
      }),
    ),
  );
});

test('主任务步数经切片拒绝负数及非有限值', () => {
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ maxSteps: -1 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('maxSteps'),
  );
  assert.throws(
    () => ConfigValidation.validateConfig(asConfig({ maxSteps: Number.NaN })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('maxSteps'),
  );
});

test('文件和环境沿用相同步数范围，SDK 开关与回合预算不进入文件', () => {
  for (const maxSteps of [0, 1, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(ConfigValidation.normalizeConfig({ maxSteps }), { maxSteps });
    assert.deepEqual(ConfigValidation.readEnvConfig({ ATTESTKERN_MAX_STEPS: String(maxSteps) }), { maxSteps });
  }
  for (const maxSteps of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => ConfigValidation.normalizeConfig({ maxSteps }), /maxSteps/);
    assert.throws(() => ConfigValidation.readEnvConfig({ ATTESTKERN_MAX_STEPS: String(maxSteps) }), /maxSteps/);
  }
  for (const key of ['turnTokenBudget', 'native', 'allowWorkspaceSkills']) {
    assert.throws(() => ConfigValidation.normalizeConfig({ [key]: true }), /未知配置项/);
  }
});

test('切片声明的 fileKeys 进入文件面白名单，声明与校验不再分叉', () => {
  const normalized = ConfigValidation.normalizeConfig({
    modelRetryMaxAttempts: 4,
    modelRetryBaseDelayMs: 250,
    costBudgetOnExceed: 'warn',
  });
  assert.equal(normalized.modelRetryMaxAttempts, 4);
  assert.equal(normalized.modelRetryBaseDelayMs, 250);
  assert.equal(normalized.costBudgetOnExceed, 'warn');
  assert.throws(() => ConfigValidation.normalizeConfig({ longTermMemoryScope: 'team' }), /longTermMemoryScope/);
  for (const key of [...modelAccessSlice.fileKeys, ...modelRoutingSlice.fileKeys, ...contextSettingsSlice.fileKeys, ...extensionSettingsSlice.fileKeys]) {
    assert.ok(ConfigValidation.knownConfigKeys().includes(key), `白名单应含 ${key}`);
  }
});

test('文件面放行切片键后，非法值仍由切片 schema fail-closed', () => {
  assert.throws(
    () => ConfigValidation.normalizeConfig({ modelRetryMaxAttempts: 0 }),
    (error: unknown) => error instanceof ConfigError && error.message.includes('maxAttempts'),
  );
  assert.throws(
    () => ConfigValidation.normalizeConfig({ costBudgetOnExceed: 'ignore' }),
    (error: unknown) => error instanceof ConfigError && error.message.includes('costBudgetOnExceed'),
  );
});

test('已迁字段退出旧类型表，每次文件校验只向所属切片投影一次', () => {
  const legacy = new Set([...Object.keys(ENUM_VALUES), ...STRING_FIELDS, ...BOOLEAN_FIELDS]);
  const overlap = [...SLICE_OWNED_FILE_KEYS].filter((key) => legacy.has(key));
  assert.deepEqual(overlap, []);
  const reads = { retry: 0, budget: 0, steps: 0, policy: 0, retrieval: 0, recall: 0 };
  ConfigValidation.validateConfig({
    get maxSteps() { reads.steps += 1; return 0; },
    get modelRetry() { reads.retry += 1; return false; },
    get costBudgetUsd() { reads.budget += 1; return 2; },
    get contextPolicy() { reads.policy += 1; return {}; },
    get retrievalContext() { reads.retrieval += 1; return {}; },
    get semanticRecall() { reads.recall += 1; return {}; },
  });
  assert.deepEqual(reads, { retry: 1, budget: 1, steps: 1, policy: 1, retrieval: 1, recall: 1 });
});

test('直接布尔校验与完整文件校验使用同一套重试和熔断规则', () => {
  for (const key of ['modelRetry', 'modelCircuitBreaker']) {
    const invalid = asConfig({ [key]: 'false' });
    assert.throws(() => ConfigFieldGuard.validateBooleanFields(invalid), ConfigError);
    assert.throws(() => ConfigValidation.validateConfig(invalid), ConfigError);
  }
});

test('文件层保留原始预算数值，切片校验不向文件写回缺省值', () => {
  for (const costBudgetUsd of [0, -1, NaN, Infinity]) {
    assert.throws(() => ConfigValidation.normalizeConfig({ costBudgetUsd }), /costBudgetUsd/);
  }
  assert.deepEqual(ConfigValidation.normalizeConfig({ modelRetry: false }), { modelRetry: false });
  assert.throws(() => ConfigValidation.mergeConfigs({ modelRetryBaseDelayMs: 20_000 }), /maxDelayMs/);
});
