/**
 * 上下文工程策略判据（M63）——配置校验与解析：非法键/非布尔拒绝、缺省两级全关
 * （当前行为显式快照）、用户键逐键覆盖出厂缺省。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { FileConfig } from '../../src/kernel/config/configFile.ts';
import { ContextPolicyConfigValidator } from '../../src/kernel/config/contextPolicyConfigValidator.ts';

const asFile = (section: unknown): FileConfig =>
  (section === undefined ? {} : { contextPolicy: section }) as unknown as FileConfig;

test('m63-context-policy: 非法值拒绝——未知键（段/阶梯两层）/ 非对象 / 非布尔', () => {
  assert.match(ContextPolicyConfigValidator.validate(asFile({ stale: 1 })) ?? '', /未知配置项/);
  assert.match(
    ContextPolicyConfigValidator.validate(asFile({ degradeLadder: { stale: true } })) ?? '',
    /未知配置项/,
  );
  assert.match(ContextPolicyConfigValidator.validate(asFile('aggressive')) ?? '', /应为对象/);
  assert.match(
    ContextPolicyConfigValidator.validate(asFile({ degradeLadder: { shapersAggressive: 'yes' } })) ?? '',
    /必须是布尔值/,
  );
  assert.match(ContextPolicyConfigValidator.validate(asFile({ degradeLadder: 'x' })) ?? '', /应为对象/);
});

test('m63-context-policy: 缺省解析 = 两级全关（当前行为显式快照），未配置即 undefined 段合法', () => {
  assert.equal(ContextPolicyConfigValidator.validate({} as FileConfig), undefined);
  const resolved = ContextPolicyConfigValidator.resolve(undefined);
  assert.deepEqual(resolved, {
    degradeLadder: { shapersAggressive: false, compactionForce: false },
    cacheGuard: { hitRateFloor: undefined },
  });
});

test('m63-context-policy: 用户键逐键覆盖出厂缺省（合法组合全放行）', () => {
  const resolved = ContextPolicyConfigValidator.resolve({
    degradeLadder: { shapersAggressive: true },
  });
  assert.equal(resolved.degradeLadder.shapersAggressive, true);
  assert.equal(resolved.degradeLadder.compactionForce, false);
  assert.equal(
    ContextPolicyConfigValidator.validate(asFile({ degradeLadder: { shapersAggressive: true, compactionForce: true } })),
    undefined,
  );
});

test('m65-cache-aware-tail: cacheGuard 校验——越界门限/未知键拒绝，合法门限放行', () => {
  assert.match(
    ContextPolicyConfigValidator.validate(asFile({ cacheGuard: { stale: 1 } })) ?? '',
    /未知配置项/,
  );
  assert.match(
    ContextPolicyConfigValidator.validate(asFile({ cacheGuard: { hitRateFloor: 1.5 } })) ?? '',
    /开区间/,
  );
  assert.equal(
    ContextPolicyConfigValidator.validate(asFile({ cacheGuard: { hitRateFloor: 0.5 } })),
    undefined,
  );
});

test('m65-cache-aware-tail: resolve——门限缺省 undefined（off），配置则透传', () => {
  assert.equal(ContextPolicyConfigValidator.resolve(undefined).cacheGuard.hitRateFloor, undefined);
  assert.equal(
    ContextPolicyConfigValidator.resolve({ cacheGuard: { hitRateFloor: 0.6 } }).cacheGuard.hitRateFloor,
    0.6,
  );
});
