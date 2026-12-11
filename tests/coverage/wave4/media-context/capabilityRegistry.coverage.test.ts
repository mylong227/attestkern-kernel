/**
 * 覆盖补测：`src/kernel/capability/capabilityRegistry.ts`（统一资产注册表）。
 *
 * 既有 `capabilityRegistry.test.ts` 钉的是「技能选择链逐位等价」；本文件补的是**资产面与治理面**
 * 的失败路径：未注册类型 / 校验不通过 / 缺名称 / 重复入册、remove 连带删记录、
 * setGovernance 的「无台账即拒」「档位只收紧」「台账留痕」，以及各委托成员的直接调用。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CapabilityRegistry } from '../../../../src/kernel/capability/capabilityRegistry.ts';
import { CapabilitySchemaRegistry } from '../../../../src/kernel/capability/capabilitySchemaRegistry.ts';
import { SkillSchema } from '../../../../src/kernel/capability/schemas/skillSchema.ts';
import type {
  CapabilityRecord,
  CapabilitySchema,
  EvalContext,
  GovernancePatch,
  SchemaValidation,
} from '../../../../src/contracts/ports/capability.ts';
import type { PromotionLedgerPort } from '../../../../src/contracts/ports/runtime/evolution/promotionLedger/promotionLedgerPort.ts';
import type { PromotionRecord } from '../../../../src/contracts/ports/runtime/evolution/promotionLedger/promotionRecord.ts';
import { SkillRegistry } from '../../../../src/kernel/skill/skillRegistry.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

/** 任意类型描述符：校验恒过（用于覆盖注册表自身的名称 / 记录校验分支）。 */
class AnySchema implements CapabilitySchema {
  public readonly kind: string;
  public readonly version = 1 as const;
  public readonly defaultTrustTier = 'core' as const;
  public readonly defaultIsolation = 'in-process' as const;
  public readonly ledgerSemantics = { chain: 'promotion', snapshot: 'registry-full' } as const;

  public constructor(kind: string) {
    this.kind = kind;
  }

  public validate(_asset: unknown): SchemaValidation {
    return { ok: true };
  }

  public evalContract(_ctx: EvalContext): (asset: unknown) => number {
    return () => 0;
  }
}

/** 记录型假台账：append 收条目并返回固定序号。 */
class FakeLedger {
  public readonly appended: PromotionRecord[] = [];
  public seq = 41;

  public append(promotion: PromotionRecord): number {
    this.appended.push(promotion);
    return this.seq;
  }
}

/** 把假台账按端口交给注册表（只消费 append）。 */
const ledgerOf = (fake: FakeLedger): PromotionLedgerPort => fake as unknown as PromotionLedgerPort;

/** 一条技能资产记录。 */
const recordOf = (
  asset: Skill,
  overrides: Partial<CapabilityRecord['governance']> = {},
): CapabilityRecord => ({
  asset,
  schemaKind: 'skill',
  lineage: { parents: [], operator: 'test', bornAt: '2026-12-06T00:00:00.000Z' },
  fitness: undefined,
  governance: {
    trustTier: 'core',
    isolation: 'vm',
    state: 'active',
    ledgerSeq: undefined,
    ...overrides,
  },
});

/** 建带技能 schema 的注册表。 */
const registryOf = (options: { readonly ledger?: PromotionLedgerPort | undefined } = {}): CapabilityRegistry => {
  const schemas = new CapabilitySchemaRegistry();
  schemas.register(new SkillSchema());
  return new CapabilityRegistry({ schemas, ...options });
};

test('put：未注册类型（schemaOf 抛错）与校验不通过都 fail-closed', () => {
  const registry = registryOf();
  const skill: Skill = { name: 's', description: 'd', instructions: 'i' };
  const unknownKind: CapabilityRecord = { ...recordOf(skill), schemaKind: 'not-registered' };
  assert.throws(() => registry.put(unknownKind), /资产类型未注册/u);
  const badRecord: CapabilityRecord = {
    asset: {},
    schemaKind: 'skill',
    lineage: { parents: [], operator: 'test', bornAt: '' },
    fitness: undefined,
    governance: { trustTier: 'core', isolation: 'vm', state: 'active', ledgerSeq: undefined },
  };
  assert.throws(
    () => registry.put(badRecord),
    /资产校验不通过（skill）/u,
  );
});

test('put：资产缺可用名称 ⇒ nameOf 抛错（schema 校验通过也不收）', () => {
  const schemas = new CapabilitySchemaRegistry();
  schemas.register(new AnySchema('wild'));
  const registry = new CapabilityRegistry({ schemas });
  const record: CapabilityRecord = {
    asset: { name: '' },
    schemaKind: 'wild',
    lineage: { parents: [], operator: 'test', bornAt: '' },
    fitness: undefined,
    governance: { trustTier: 'core', isolation: 'vm', state: 'active', ledgerSeq: undefined },
  };
  assert.throws(() => registry.put(record), /资产缺少可用名称/u);
});

test('remove：存在时连带删除资产记录，不存在时幂等返回 false', () => {
  const registry = registryOf();
  const skill: Skill = { name: 'gone', description: 'd', instructions: 'i' };
  registry.put(recordOf(skill));
  assert.ok(registry.recordOf('gone') !== undefined);
  assert.equal(registry.remove('gone'), true);
  assert.equal(registry.recordOf('gone'), undefined, '记录不得继续可见');
  assert.equal(registry.remove('gone'), false);
});

test('setGovernance：资产不存在 / 无台账都拒绝（无账不生效）', () => {
  const registry = registryOf();
  assert.throws(() => registry.setGovernance('missing', { state: 'frozen' }), /资产不存在/u);

  const skill: Skill = { name: 'governed', description: 'd', instructions: 'i' };
  registry.register(skill);
  assert.throws(
    () => registry.setGovernance('governed', { trustTier: 'signed' }),
    /治理变更被拒（无台账不生效）/u,
  );
});

test('setGovernance：档位只可收紧，放宽请求抛错（信任档 / 隔离档各一例）', () => {
  const fake = new FakeLedger();
  const registry = registryOf({ ledger: ledgerOf(fake) });
  const skill: Skill = { name: 'relax', description: 'd', instructions: 'i' };
  registry.put(recordOf(skill, { trustTier: 'evolved', isolation: 'wasm' }));

  assert.throws(
    () => registry.setGovernance('relax', { trustTier: 'core' }),
    /信任档只可收紧不可放宽：evolved → core/u,
  );
  assert.throws(
    () => registry.setGovernance('relax', { isolation: 'vm' }),
    /隔离档只可收紧不可放宽：wasm → vm/u,
  );
  assert.equal(fake.appended.length, 0, '被拒的补丁不得留台账');
});

test('setGovernance：收紧 + 状态转移写台账并回填 ledgerSeq', () => {
  const fake = new FakeLedger();
  const registry = registryOf({ ledger: ledgerOf(fake) });
  const skill: Skill = { name: 'tighten', description: 'd', instructions: 'i' };
  registry.put(recordOf(skill, { trustTier: 'core', isolation: 'vm' }));

  const updated = registry.setGovernance('tighten', {
    trustTier: 'signed',
    isolation: 'os-sandbox',
    state: 'frozen',
  });
  assert.equal(updated.governance.trustTier, 'signed');
  assert.equal(updated.governance.isolation, 'os-sandbox');
  assert.equal(updated.governance.state, 'frozen');
  assert.equal(updated.governance.ledgerSeq, 41);
  assert.deepEqual(fake.appended, [
    {
      name: 'tighten',
      source: 'governance:signed/os-sandbox/frozen',
      action: 'governance',
    },
  ]);
  assert.equal(registry.recordOf('tighten'), updated, '记录表替换为带台账序号的版本');

  // 缺省补丁：档位保持原值，状态保持原值（tighten 的 requested===undefined 分支）。
  const unchanged = registry.setGovernance('tighten', {});
  assert.equal(unchanged.governance.trustTier, 'signed');
  assert.equal(unchanged.governance.isolation, 'os-sandbox');
  assert.equal(unchanged.governance.state, 'frozen');
  assert.equal(fake.appended.length, 2);
});

test('委托成员：selectForPrompt / rankForPrompt / render / list / get / match 直接可用', () => {
  const skills = new SkillRegistry();
  const schemas = new CapabilitySchemaRegistry();
  schemas.register(new SkillSchema());
  const registry = new CapabilityRegistry({ schemas, skills });
  const skill: Skill = { name: 'delegate', description: '委托', instructions: '按名字返回。', tags: ['委托'] };
  registry.register(skill);

  assert.deepEqual(registry.list().map((entry) => entry.name), ['delegate']);
  assert.strictEqual(registry.get('delegate'), skill);
  assert.deepEqual(registry.match('delegate').map((entry) => entry.name), ['delegate']);
  assert.ok(registry.selectForPrompt('delegate').length >= 1);
  assert.ok(registry.rankForPrompt('delegate').length >= 1);
  assert.match(registry.render(skill), /delegate/u);
  assert.deepEqual(registry.recordsOfKind('skill'), []);
});

test('recordsOfKind：只返回指定类型且保持注册序', () => {
  const schemas = new CapabilitySchemaRegistry();
  schemas.register(new SkillSchema());
  const registry = new CapabilityRegistry({ schemas });
  registry.put(recordOf({ name: 'a', description: 'd', instructions: 'i' }));
  registry.put(recordOf({ name: 'b', description: 'd', instructions: 'i' }));
  assert.deepEqual(registry.recordsOfKind('skill').map((record) => (record.asset as Skill).name), ['a', 'b']);
  assert.deepEqual(registry.recordsOfKind('operator'), []);
});

test('replace / composeByTwist：委托面行为与内部注册表一致，组合结果自动入册', () => {
  const registry = registryOf();
  const first: Skill = { name: 'first', description: '甲', instructions: '甲步骤。', tags: ['甲'] };
  const second: Skill = { name: 'second', description: '乙', instructions: '乙步骤。', tags: ['乙'] };
  registry.register(first);
  registry.register(second);
  const replaced: Skill = { ...first, description: '甲改' };
  registry.replace(replaced);
  assert.equal(registry.get('first')?.description, '甲改');

  const composed = registry.composeByTwist(first, second);
  assert.ok(composed.name.length > 0);
  assert.ok(registry.get(composed.name) !== undefined, '组合产物必须落进同一张技能表');

  registry.put(recordOf(first));
  assert.throws(() => registry.put(recordOf(first)), /资产重复入册: first/u);
});

test('GovernancePatch 常量面：只读对象可用于类型收窄（运行期无副作用）', () => {
  const patch: GovernancePatch = { state: 'revoked' };
  assert.equal(patch.state, 'revoked');
});
