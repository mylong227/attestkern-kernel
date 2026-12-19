/**
 * 阶段 1 首条垂直链（modelAccess slice）的解析矩阵：缺省、合法覆盖、非法类型/范围、
 * 未知键、跨字段冲突、与旧行为等价。每切片按方案 §9.3 步骤 7 的最小矩阵覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { z } from 'zod';

import { ConfigComposer } from '../../../src/kernel/composition/configComposer.ts';
import { MANIFEST_SLICES } from '../../../src/kernel/composition/moduleManifest.ts';
import { ConfigSlice } from '../../../src/kernel/config/slices/configSlice.ts';
import { ModelAccessProjection } from '../../../src/kernel/config/slices/modelAccessProjection.ts';
import { modelAccessSchema, modelAccessSlice } from '../../../src/kernel/config/slices/modelAccessSlice.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';

test('modelAccess：缺省值与旧行为逐字等价（retry/circuit 默认开，3/500/15000/0.1，5/30000）', () => {
  const cfg = modelAccessSlice.parse({});
  assert.equal(cfg.retryEnabled, true);
  assert.equal(cfg.maxAttempts, 3);
  assert.equal(cfg.baseDelayMs, 500);
  assert.equal(cfg.maxDelayMs, 15_000);
  assert.equal(cfg.jitter, 0.1);
  assert.equal(cfg.circuitEnabled, true);
  assert.equal(cfg.failureThreshold, 5);
  assert.equal(cfg.openMs, 30_000);
});

test('modelAccess：显式 false 关闭 retry/circuit（0 关闭语义保留）', () => {
  const cfg = modelAccessSlice.parse({ retryEnabled: false, circuitEnabled: false });
  assert.equal(cfg.retryEnabled, false);
  assert.equal(cfg.circuitEnabled, false);
});

test('modelAccess：合法覆盖生效', () => {
  const cfg = modelAccessSlice.parse({
    maxAttempts: 5,
    baseDelayMs: 100,
    maxDelayMs: 2_000,
    jitter: 0.25,
    failureThreshold: 7,
    openMs: 1_000,
  });
  assert.equal(cfg.maxAttempts, 5);
  assert.equal(cfg.baseDelayMs, 100);
  assert.equal(cfg.maxDelayMs, 2_000);
  assert.equal(cfg.jitter, 0.25);
  assert.equal(cfg.failureThreshold, 7);
  assert.equal(cfg.openMs, 1_000);
});

test('modelAccess：非法类型/范围 fail-closed（非整数、小数、越界、jitter>1）', () => {
  const bad: ReadonlyArray<unknown> = [
    { maxAttempts: 0 },
    { maxAttempts: 1.5 },
    { baseDelayMs: -1 },
    { jitter: 1.2 },
    { jitter: -0.1 },
    { failureThreshold: 0 },
    { openMs: 0 },
    { retryEnabled: 'yes' },
  ];
  for (const raw of bad) {
    assert.throws(() => modelAccessSlice.parse(raw), z.ZodError, JSON.stringify(raw));
  }
});

test('modelAccess：未知键 fail-closed', () => {
  assert.throws(() => modelAccessSlice.parse({ maxAttempts: 3, unknownKey: 1 }), z.ZodError);
});

test('modelAccess：跨字段 maxDelayMs < baseDelayMs 被拒', () => {
  assert.throws(
    () => modelAccessSlice.parse({ baseDelayMs: 1_000, maxDelayMs: 500 }),
    z.ZodError,
  );
});

test('modelAccess：tryParse/issuePaths 不抛错，供诊断使用', () => {
  const good = new ConfigSlice('probe', 'test', modelAccessSchema, [], []);
  assert.ok(good.tryParse({}) !== undefined);
  assert.deepEqual(good.issuePaths({}), []);
  assert.equal(good.tryParse({ maxAttempts: 0 }), undefined);
  assert.ok(good.issuePaths({ maxAttempts: 0 }).length > 0);
});

test('ModelAccessProjection：旧配置字段映射到切片且与解析结果一致', () => {
  const partial = {
    modelRetry: false,
    modelRetryMaxAttempts: 4,
    modelRetryBaseDelayMs: 200,
    modelCircuitBreaker: false,
    modelCircuitBreakerThreshold: 6,
    modelCircuitBreakerOpenMs: 9_000,
  } as AttestConfig;
  const cfg = ModelAccessProjection.of(partial);
  assert.equal(cfg.retryEnabled, false);
  assert.equal(cfg.maxAttempts, 4);
  assert.equal(cfg.baseDelayMs, 200);
  assert.equal(cfg.circuitEnabled, false);
  assert.equal(cfg.failureThreshold, 6);
  assert.equal(cfg.openMs, 9_000);
});

test('ConfigComposer：按切片 id 组合、冻结快照、缺切片取默认', () => {
  const composer = new ConfigComposer(MANIFEST_SLICES);
  const snapshot = composer.compose({ modelAccess: { maxAttempts: 9 } });
  assert.equal(Object.isFrozen(snapshot), true);
  const access = snapshot['modelAccess'] as { maxAttempts: number; retryEnabled: boolean };
  assert.equal(access.maxAttempts, 9);
  assert.equal(access.retryEnabled, true);
  assert.equal(Object.isFrozen(access), true);
  const defaults = composer.compose({});
  assert.equal((defaults['modelAccess'] as { maxAttempts: number }).maxAttempts, 3);
});

test('ConfigComposer：切片失败 fail-closed（带机读码 CONFIG_ERROR）且重复 id 启动失败', () => {
  const composer = new ConfigComposer(MANIFEST_SLICES);
  assert.throws(
    () => composer.compose({ modelAccess: { maxAttempts: 0 } }),
    (error: unknown) => error instanceof Error && (error as { code?: string }).code === 'CONFIG_ERROR',
  );
  assert.throws(
    () => new ConfigComposer([modelAccessSlice, modelAccessSlice]),
    (error: unknown) => error instanceof Error && error.message.includes('重复切片 id'),
  );
});
