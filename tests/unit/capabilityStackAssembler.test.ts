/**
 * 资产协议装配判据（`CapabilityStackAssembler`，L0 → L1，2026-11-08）。
 *
 * 装配器把资产层接进组合根，且**只收紧不放宽**档位下限。本套用例钉住：
 *  1. `enabled !== true` ⇒ 不装配（零行为变更）；
 *  2. 开启后注册三种内置类型、共享同一个技能注册表、评估器就位；
 *  3. `isolationDefaults` 更严时生效（external / os-sandbox），更松时被出厂下限挡住
 *     （core / in-process 不生效）——「配置不能放松默认档」是 ADR-0009 决策 6 的落点。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CapabilityStackAssembler } from '../../src/kernel/config/capabilityStackAssembler.ts';
import { SkillRegistry } from '../../src/kernel/skill/skillRegistry.ts';

test('未开启（缺省 / enabled:false）⇒ 不装配，零行为变更', () => {
  assert.equal(CapabilityStackAssembler.assemble({ skillRegistry: new SkillRegistry() }), undefined);
  assert.equal(
    CapabilityStackAssembler.assemble({
      skillRegistry: new SkillRegistry(),
      config: { enabled: false },
    }),
    undefined,
  );
});

test('开启 ⇒ 注册 skill / workflow-template / wasm-skill，且共享同一技能注册表', () => {
  const skillRegistry = new SkillRegistry();
  const stack = CapabilityStackAssembler.assemble({
    skillRegistry,
    config: { enabled: true },
  });
  assert.ok(stack !== undefined);
  const kinds = [...stack.schemas.kinds()].sort();
  assert.deepEqual(kinds, ['skill', 'wasm-skill', 'workflow-template']);
  assert.ok(stack.registry !== undefined);
  assert.ok(stack.evaluator !== undefined);
  // 出厂下限：evolved + vm（签名/进化产物按最严起步）。
  assert.deepEqual(stack.defaults, { trustTier: 'evolved', isolation: 'vm' });
});

test('isolationDefaults 更严 ⇒ 生效（external / os-sandbox）', () => {
  const stack = CapabilityStackAssembler.assemble({
    skillRegistry: new SkillRegistry(),
    config: { enabled: true, isolationDefaults: { trustTier: 'external', isolation: 'os-sandbox' } },
  });
  assert.deepEqual(stack?.defaults, { trustTier: 'external', isolation: 'os-sandbox' });
});

test('isolationDefaults 更松 ⇒ 不生效（只收紧，绝不放宽）', () => {
  const stack = CapabilityStackAssembler.assemble({
    skillRegistry: new SkillRegistry(),
    config: { enabled: true, isolationDefaults: { trustTier: 'core', isolation: 'in-process' } },
  });
  assert.deepEqual(stack?.defaults, { trustTier: 'evolved', isolation: 'vm' });
});

test('恰好等于出厂下限 ⇒ 保持（同档不冲突）', () => {
  const stack = CapabilityStackAssembler.assemble({
    skillRegistry: new SkillRegistry(),
    config: { enabled: true, isolationDefaults: { trustTier: 'evolved', isolation: 'vm' } },
  });
  assert.deepEqual(stack?.defaults, { trustTier: 'evolved', isolation: 'vm' });
});

