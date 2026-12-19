import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigFieldGuard } from '../../../src/kernel/config/configError/configFieldGuard.ts';
import { ConfigError } from '../../../src/kernel/config/configError/configError.ts';
import { SLICE_OWNED_FILE_KEYS } from '../../../src/kernel/config/configError/configSliceFieldGuard.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';
import type { FileConfig } from '../../../src/kernel/config/configFile.ts';
import { costBudgetSlice } from '../../../src/kernel/config/slices/costBudgetSlice.ts';
import { modelAccessSlice } from '../../../src/kernel/config/slices/modelAccessSlice.ts';

const asConfig = (raw: Record<string, unknown>): FileConfig => raw as unknown as FileConfig;

test('已迁字段集合由 slice 的 fileKeys 派生，未硬编码第二份清单', () => {
  for (const key of [...modelAccessSlice.fileKeys, ...costBudgetSlice.fileKeys]) {
    assert.ok(SLICE_OWNED_FILE_KEYS.has(key), `应包含 ${key}`);
  }
  assert.ok(SLICE_OWNED_FILE_KEYS.has('costBudgetSoftRatio'));
  assert.ok(SLICE_OWNED_FILE_KEYS.has('modelCircuitBreakerThreshold'));
  assert.ok(!SLICE_OWNED_FILE_KEYS.has('maxSteps'), '未迁字段不得被误纳入');
});

test('文件层委托：已迁字段非法值经 ConfigFieldGuard 直接调用也 fail-closed', () => {
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ costBudgetSoftRatio: 1.5 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('(0,1]'),
  );
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ costBudgetUsd: 0 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('costBudgetUsd'),
  );
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ modelCircuitBreakerThreshold: 0 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('failureThreshold'),
  );
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ turnCostEnvelopeUsd: -1 })),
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

test('未迁字段仍由旧清单判定，规则未被委托路径取代', () => {
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ maxSteps: -1 })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('maxSteps'),
  );
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields(asConfig({ maxSteps: Number.NaN })),
    (error: unknown) => error instanceof ConfigError && error.message.includes('maxSteps'),
  );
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
  for (const key of modelAccessSlice.fileKeys) {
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
