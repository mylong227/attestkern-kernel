/**
 * 覆盖率补测（final2 / core）：`RuntimeFlags` 全部访问器的「缺省值 / 合法值 / 非法值」三态。
 *
 * 覆盖目标：
 *  - 布尔开关：缺省语义（`!== '0'` 类）与显式开关两路；
 *  - `softTokenBudget`：未配置 / 空串 / 合法非负 / 非法 / 负数；
 *  - `optionalPositiveInt` 系列（maxOutputTokens / contextWindow / turnTokenBudget / softTokenBudget）：
 *    未配置 / 空串 / 正整数 / 小数向下取整 / 非法 / 零；
 *  - `int` / `positiveOrZero`：合法值取整、非法值回落；
 *  - `provenanceGuard`：`1` / `true` / `0` / `false` / 未配置 / 三态字符串。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import type { RuntimeFlags } from '../../../../src/kernel/core/runtimeFlags.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';

const flagsOf = (env: Readonly<Record<string, string>>): RuntimeFlags => runtimePolicyResolver.resolve(env);

test('布尔开关：缺省全开，显式开关按语义翻转', () => {
  const defaults = flagsOf({});
  assert.strictEqual(defaults.repoMapEnabled, true);
  assert.strictEqual(defaults.contextShapersEnabled, true);
  assert.strictEqual(defaults.planningGuardEnabled, true);
  assert.strictEqual(defaults.loopGuardEnabled, true);
  assert.strictEqual(defaults.reviewBlock, false);
  assert.strictEqual(defaults.trustedMemoryOnly, false);
  assert.strictEqual(defaults.memoryPrimerEnabled, false);

  const off = flagsOf({
    [ENV.repoMap]: '0',
    [ENV.contextShapers]: '0',
    [ENV.planningGuard]: '0',
    [ENV.loopguard]: '0',
    [ENV.reviewBlock]: '1',
    [ENV.memoryTrustedOnly]: '1',
    [ENV.memoryPrimer]: '1',
  });
  assert.strictEqual(off.repoMapEnabled, false);
  assert.strictEqual(off.contextShapersEnabled, false);
  assert.strictEqual(off.planningGuardEnabled, false);
  assert.strictEqual(off.loopGuardEnabled, false);
  assert.strictEqual(off.reviewBlock, true);
  assert.strictEqual(off.trustedMemoryOnly, true);
  assert.strictEqual(off.memoryPrimerEnabled, true);
});

test('softTokenBudget：未配置 / 空串 / 合法 / 小数 / 非法 / 负数', () => {
  assert.strictEqual(flagsOf({}).softTokenBudget, undefined);
  assert.strictEqual(flagsOf({ [ENV.turnSoftTokenBudget]: '' }).softTokenBudget, undefined);
  assert.strictEqual(flagsOf({ [ENV.turnSoftTokenBudget]: '9' }).softTokenBudget, 9);
  assert.strictEqual(flagsOf({ [ENV.turnSoftTokenBudget]: '9.8' }).softTokenBudget, 9);
  assert.strictEqual(flagsOf({ [ENV.turnSoftTokenBudget]: 'abc' }).softTokenBudget, undefined);
  assert.strictEqual(flagsOf({ [ENV.turnSoftTokenBudget]: '-3' }).softTokenBudget, undefined);
});

test('optionalPositiveInt 系列：未配置 / 空串 / 正整数 / 小数 / 零 / 非法', () => {
  assert.strictEqual(flagsOf({}).maxOutputTokens, undefined);
  assert.strictEqual(flagsOf({ [ENV.maxOutputTokens]: '' }).maxOutputTokens, undefined);
  assert.strictEqual(flagsOf({ [ENV.maxOutputTokens]: '256' }).maxOutputTokens, 256);
  assert.strictEqual(flagsOf({ [ENV.maxOutputTokens]: '256.9' }).maxOutputTokens, 256);
  assert.strictEqual(flagsOf({ [ENV.maxOutputTokens]: '0' }).maxOutputTokens, undefined);
  assert.strictEqual(flagsOf({ [ENV.maxOutputTokens]: 'nope' }).maxOutputTokens, undefined);

  assert.strictEqual(flagsOf({}).contextWindow, undefined);
  assert.strictEqual(flagsOf({ [ENV.contextWindow]: '32000' }).contextWindow, 32_000);

  assert.strictEqual(flagsOf({}).turnTokenBudget, 0);
  assert.strictEqual(flagsOf({ [ENV.turnTokenBudget]: '77' }).turnTokenBudget, 77);
  assert.strictEqual(flagsOf({ [ENV.turnTokenBudget]: '0' }).turnTokenBudget, 0);
});

test('int / durationOrOff / skillBudgetChars：合法取整、非法回落、零语义', () => {
  assert.strictEqual(flagsOf({}).skillBudgetChars, 12_000);
  assert.strictEqual(flagsOf({ [ENV.skillBudgetChars]: '500' }).skillBudgetChars, 500);
  assert.strictEqual(flagsOf({ [ENV.skillBudgetChars]: '0' }).skillBudgetChars, 12_000);
  assert.strictEqual(flagsOf({ [ENV.skillBudgetChars]: 'x' }).skillBudgetChars, 12_000);

  const flags = flagsOf({ custom: '12' });
  assert.strictEqual(flags.int('custom', 5), 12);
  assert.strictEqual(flags.int('missing', 5), 5);
  assert.strictEqual(flags.int('custom-zero', 5), 5);

  assert.strictEqual(flagsOf({}).loopMaxMs, 8 * 60 * 60 * 1000);
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: '1000' }).loopMaxMs, 1000);
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: '0' }).loopMaxMs, 0, '0 = 显式关闭（明确意图）');
  // R4/p13-4：非法值不得静默关掉安全阀——fail-closed 回退缺省（旧实现返回 0 = 永不超时）。
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: 'bad' }).loopMaxMs, 8 * 60 * 60 * 1000);
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: '8h' }).loopMaxMs, 8 * 60 * 60 * 1000);
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: '-1' }).loopMaxMs, 8 * 60 * 60 * 1000);
  assert.strictEqual(flagsOf({ [ENV.loopMaxMs]: '1.5' }).loopMaxMs, 8 * 60 * 60 * 1000);
  assert.strictEqual(flagsOf({}).loopSoftMs, 30 * 60_000);
  assert.strictEqual(flagsOf({ [ENV.loopSoftMs]: '42' }).loopSoftMs, 42);
  assert.strictEqual(flagsOf({ [ENV.loopSoftMs]: 'bad' }).loopSoftMs, 30 * 60_000);
});

test('provenanceGuard：未配置 / 空串 / 二值兼容 / 三态字符串', () => {
  assert.strictEqual(flagsOf({}).provenanceGuard, 'off');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: '' }).provenanceGuard, 'off');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: '1' }).provenanceGuard, 'enforce');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: 'true' }).provenanceGuard, 'enforce');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: '0' }).provenanceGuard, 'off');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: 'false' }).provenanceGuard, 'off');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: 'shadow' }).provenanceGuard, 'shadow');
  assert.strictEqual(flagsOf({ [ENV.provenanceGuard]: 'enforce' }).provenanceGuard, 'enforce');
});
