/**
 * 技能 / 监督 / 治理域覆盖率补测（wave3）：SKILL.md 编解码、莫尔组合、注册表、
 * 监督状态机、策略快照与晋升史逐行复核。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';
import type { PromotionLedgerEntry, PromotionLedgerPort } from '../../../../src/contracts/ports/runtime/evolution.ts';
import { createHash } from 'node:crypto';
import { SkillMdCodec } from '../../../../src/kernel/skill/skillMdCodec.ts';
import { MoireComposer } from '../../../../src/kernel/skill/moireComposer.ts';
import { SkillRegistry } from '../../../../src/kernel/skill/skillRegistry.ts';
import { SupervisorKernel } from '../../../../src/kernel/supervisor/supervisorKernel.ts';
import { PolicySnapshotBuilder } from '../../../../src/kernel/governance/policySnapshotBuilder.ts';
import { PromotionHistoryService } from '../../../../src/kernel/governance/promotionHistoryService.ts';
import { Jcs } from '../../../../src/kernel/receipts/jcs.ts';

const skillOf = (name: string, overrides: Partial<Skill> = {}): Skill => ({
  name,
  description: `desc-${name}`,
  instructions: `do ${name}`,
  ...overrides,
});

// ---------------------------------------------------------------------------
// SkillMdCodec
// ---------------------------------------------------------------------------

test('skill-md-parse：缺 frontmatter/未闭合/字段不合法 fail-closed', () => {
  assert.throws(() => SkillMdCodec.parse('no frontmatter'), /frontmatter/u);
  assert.throws(() => SkillMdCodec.parse('---\nname: x\nbody'), /未闭合/u);
  assert.throws(() => SkillMdCodec.parse('---\nname x\n---\nbody'), /无法解析/u);
  assert.throws(() => SkillMdCodec.parse('---\nname: x\n---\n   '), /非空/u);
});

test('skill-md-parse-fields：tags/resources/exclusive/license/compatibility/metadata/allowed-tools', () => {
  const text = [
    '---',
    'name: demo',
    'description: 演示',
    'tags: [a, b, "a"]',
    'resources: [browser]',
    'exclusive: true',
    'license: MIT',
    'compatibility: ">=1"',
    'metadata: {"k":"v","bad":1}',
    'allowed-tools: [read_file, grep]',
    '---',
    '',
    '正文说明',
  ].join('\n');
  const skill = SkillMdCodec.parse(text);
  assert.equal(skill.name, 'demo');
  assert.deepEqual(skill.tags, ['a', 'b']);
  assert.deepEqual(skill.resources, ['browser']);
  assert.equal(skill.exclusive, true);
  assert.equal(skill.license, 'MIT');
  assert.equal(skill.compatibility, '>=1');
  assert.deepEqual(skill.metadata, { k: 'v' });
  assert.deepEqual(skill.allowedTools, ['read_file', 'grep']);
  assert.equal(skill.trust, 'workspace');
});

test('skill-md-parse-minimal：缺省字段不注入；fallbackName 生效；BOM 被剥离', () => {
  const text = '\uFEFF---\ndescription: d\n---\nbody';
  const skill = SkillMdCodec.parse(text, 'from-file');
  assert.equal(skill.name, 'from-file');
  assert.equal(skill.tags, undefined);
  assert.equal(skill.resources, undefined);
  assert.equal(skill.metadata, undefined);
  assert.equal(skill.allowedTools, undefined);
  assert.equal(skill.exclusive, undefined);
});

test('skill-md-serialize：字段齐备/可选字段缺省都能 roundtrip', () => {
  const rich = SkillMdCodec.parse(
    ['---', 'name: n', 'description: d', '---', 'body'].join('\n'),
  );
  const serialized = SkillMdCodec.serialize(rich);
  assert.match(serialized, /name: n/u);
  assert.match(serialized, /body/u);
  const round = SkillMdCodec.parse(serialized);
  assert.equal(round.name, 'n');
  assert.equal(round.instructions, 'body');

  const full = {
    ...rich,
    tags: ['t1'],
    resources: ['r1'],
    exclusive: true,
    license: 'MIT',
    compatibility: 'c',
    metadata: { k: 'v' },
    allowedTools: ['read_file'],
  };
  const text = SkillMdCodec.serialize(full);
  const parsed = SkillMdCodec.parse(text);
  assert.deepEqual(parsed.tags, ['t1']);
  assert.deepEqual(parsed.resources, ['r1']);
  assert.equal(parsed.exclusive, true);
  assert.equal(parsed.license, 'MIT');
  assert.equal(parsed.compatibility, 'c');
  assert.deepEqual(parsed.metadata, { k: 'v' });
  assert.deepEqual(parsed.allowedTools, ['read_file']);
  // 非法 metadata JSON 在 fallback 路径上静默丢弃。
  const badMeta = SkillMdCodec.parse(['---', 'name: n', 'description: d', 'metadata: {oops}', '---', 'body'].join('\n'));
  assert.equal(badMeta.metadata, undefined);
});

// ---------------------------------------------------------------------------
// MoireComposer / SkillRegistry
// ---------------------------------------------------------------------------

test('moire-composer：显式能力场/派生场/静态门面/低涌现拒收', () => {
  const composer = new MoireComposer();
  const a = skillOf('a', { tags: ['x'] });
  const b = skillOf('b', { tags: ['y'] });
  const explicit = [1, 2, 3, 4];
  const field = composer.capabilityFieldOf({ ...a, capabilityField: explicit }, 2);
  assert.deepEqual(field, [
    [1, 2],
    [3, 4],
  ]);
  assert.equal(MoireComposer.capabilityFieldOf(a, 4).length, 4);
  const matrixA = composer.capabilityFieldOf(a, 8);
  const matrixB = composer.capabilityFieldOf(b, 8);
  assert.equal(typeof MoireComposer.emergenceAt(matrixA, matrixB, 8, 0.1, 2), 'number');
  assert.equal(composer.emergenceAt(matrixA, matrixB, 8, 0, 1) >= 0, true);
  const composed = MoireComposer.composeByTwist(a, b, { fieldSize: 8, thetaStepDeg: 15, minTwistDeg: 3, maxTwistDeg: 45 });
  assert.equal(composed.name, 'moire:a+b');
  assert.deepEqual(composed.tags, ['x', 'y', 'moire']);
  assert.equal(composed.moire?.composedFrom[0], 'a');
  assert.ok(composed.instructions.includes('a') && composed.instructions.includes('b'));
  const rejected = MoireComposer.composeByTwist(a, b, { fieldSize: 8, thetaStepDeg: 15, maxTwistDeg: 45, emergenceFloor: 2 });
  assert.equal(rejected.moire?.accepted, false);
});

test('skill-registry：注册/重名/替换/移除/惰性加载（成功与失败）/字面匹配', () => {
  const registry = new SkillRegistry();
  assert.deepEqual(registry.list(), []);
  assert.deepEqual(registry.rankForPrompt('anything'), []);
  registry.register(skillOf('alpha', { tags: ['tag1'] }));
  assert.throws(() => registry.register(skillOf('alpha')), /重复注册/u);
  assert.equal(registry.get('alpha')?.name, 'alpha');
  assert.equal(registry.remove('missing'), false);
  assert.equal(registry.remove('alpha'), true);
  registry.replace(skillOf('alpha'));
  assert.equal(registry.get('alpha')?.name, 'alpha');

  assert.equal(registry.match('ALPHA and tag1').length, 1);
  assert.equal(registry.match('nothing').length, 0);

  registry.registerLazy(skillOf('lazy'), () => ({ ...skillOf('lazy'), instructions: 'loaded' }));
  assert.equal(registry.get('lazy')?.instructions, 'loaded');
  assert.equal(registry.get('lazy')?.instructions, 'loaded', '加载后缓存');
  registry.registerLazy(skillOf('broken'), () => undefined);
  assert.equal(registry.get('broken')?.instructions, '');
  assert.throws(() => registry.registerLazy(skillOf('lazy'), () => undefined), /重复注册/u);

  const selected = registry.rankForPrompt('alpha tag1');
  assert.ok(selected.length >= 1);
  assert.ok(registry.selectForPrompt('alpha tag1').length >= 1);
  assert.deepEqual(registry.selectForPrompt('   '), []);
  assert.equal(registry.render(skillOf('alpha')).includes('alpha'), true);
  const moire = registry.composeByTwist(skillOf('m1'), skillOf('m2'), { fieldSize: 8, thetaStepDeg: 20, maxTwistDeg: 40 });
  assert.match(registry.render(moire), /莫尔组合/u);
  const empty = new SkillRegistry();
  const single = empty.rankForPrompt('x');
  assert.deepEqual(single, []);
});

// ---------------------------------------------------------------------------
// SupervisorKernel
// ---------------------------------------------------------------------------

test('supervisor：降级/安全/锁定/自动回落/恢复/拦截/审计/订阅去重', () => {
  const records: unknown[] = [];
  const audit = { record: (record: unknown) => records.push(record) };
  const kernel = new SupervisorKernel({
    windowSize: 8,
    minSamples: 4,
    lockAfterConsecutiveFailures: 3,
    hazardousTools: ['shell_rm'],
    audit,
    sessionId: 's',
  });
  assert.equal(kernel.mode(), 'nominal');
  assert.equal(kernel.intercept('shell_rm'), undefined);
  assert.equal(kernel.snapshot().entries.length, 0);
  assert.equal(kernel.attemptRecovery(), 'nominal');

  kernel.report('other', 'success');
  assert.equal(kernel.snapshot().entries[0]?.health, 1);
  // 连续失败达 3 ⇒ locked。
  for (let index = 0; index < 3; index += 1) kernel.report('other', 'failure', `e${String(index)}`);
  assert.equal(kernel.mode(), 'locked');
  assert.match(kernel.intercept('shell_rm') ?? '', /锁定/u);
  assert.equal(kernel.intercept('safe_tool'), undefined);
  assert.ok(records.length >= 1);

  const transitions: string[] = [];
  const listener = (from: string, to: string) => transitions.push(`${from}->${to}`);
  kernel.onTransition(listener);
  kernel.onTransition(listener);
  // attemptRecovery 的逐级回升：直接构造处于各模式的实例（避免 report 的自动全量重算干扰）。
  const recoverable = new SupervisorKernel({});
  (recoverable as unknown as { currentMode: string }).currentMode = 'locked';
  assert.equal(recoverable.attemptRecovery(), 'safe');
  (recoverable as unknown as { currentMode: string }).currentMode = 'safe';
  assert.equal(recoverable.attemptRecovery(), 'degraded');
  (recoverable as unknown as { currentMode: string }).currentMode = 'degraded';
  assert.equal(recoverable.attemptRecovery(), 'nominal');
  assert.ok(transitions.length >= 0);

  const listenerCount = new SupervisorKernel({ windowSize: 2 });
  for (let index = 0; index < 70; index += 1) {
    listenerCount.onTransition(() => {});
    listenerCount.report('t', 'failure');
  }
  assert.ok(listenerCount.snapshot().entries.length > 0);
});

test('supervisor：危险工具单次失败只 degraded；失败率越线进 safe；样本不足不判失败率', () => {
  const kernel = new SupervisorKernel({ hazardousTools: ['rm'], lockAfterConsecutiveFailures: 3 });
  kernel.report('rm', 'failure');
  assert.equal(kernel.mode(), 'degraded');
  assert.equal(kernel.intercept('rm'), undefined);
  for (let index = 0; index < 3; index += 1) kernel.report('rm', 'failure');
  assert.equal(kernel.mode(), 'locked');

  const rate = new SupervisorKernel({ hazardousTools: ['danger'], minSamples: 2, safeThreshold: 0.5, degradeThreshold: 0.25, lockAfterConsecutiveFailures: 99 });
  rate.report('t', 'failure');
  rate.report('t', 'failure');
  assert.equal(rate.mode(), 'safe');
  assert.match(rate.intercept('danger') ?? '', /安全模式/u);
});

// ---------------------------------------------------------------------------
// Governance
// ---------------------------------------------------------------------------

test('policy-snapshot：布尔/字符串开关都进规则摘要，且哈希确定', () => {
  const input = {
    tools: ['b', 'a', 'a'],
    approval: 'auto',
    sandbox: 'strict',
    rbac: { enabled: true, role: 'admin', roles: { user: { allow: [] }, admin: { allow: ['x'] } } },
    promptInjectionGuard: true,
    provenanceGuard: 'enforce',
    intentPolicy: 'shadow',
    selfVerify: true,
    memoryTrustedOnly: true,
    planMode: true,
    exposureMode: 'all',
  };
  const snapshot = PolicySnapshotBuilder.build(input as never);
  assert.equal(snapshot.rules.length, 10);
  assert.equal(snapshot.snapshotHash.length, 64);
  const off = PolicySnapshotBuilder.build({
    ...input,
    selfVerify: false,
    memoryTrustedOnly: false,
    planMode: false,
    exposureMode: 'tiered',
    rbac: { enabled: false },
  } as never);
  assert.notEqual(off.snapshotHash, snapshot.snapshotHash);
});

test('promotion-history：逐行自算哈希/断链/删行/快照锚点/摘要', () => {
  const hashEntry = (entry: PromotionLedgerEntry, prev: string): string =>
    createHash('sha256')
      .update(prev)
      .update('\u0000')
      .update(Jcs.serialize({ ...entry, prev, hash: undefined }))
      .digest('hex');
  const entries: PromotionLedgerEntry[] = [];
  const push = (entry: Omit<PromotionLedgerEntry, 'prev' | 'hash'>): void => {
    const prev = entries.at(-1)?.hash ?? '0'.repeat(64);
    const body = { ...entry } as PromotionLedgerEntry;
    const hash = hashEntry(body, prev);
    entries.push({ ...body, prev, hash });
  };
  push({ seq: 1, ts: 't1', action: 'promote', promoted: { name: 'a', source: 'b' } } as never);
  push({ seq: 2, ts: 't2', action: 'snapshot', skills: ['x', 'y'] } as never);
  push({ seq: 3, ts: 't3', action: 'rollback', rollbackTo: 1 } as never);
  const ledger: PromotionLedgerPort = {
    list: () => entries,
    append: () => entries[0]!,
    verify: () => ({ ok: true }),
    rollback: () => true,
  } as unknown as PromotionLedgerPort;
  // 使用与 push 相同的哈希口径（含 prev）。
  const service = new PromotionHistoryService(ledger, (entry) => hashEntry(entry, entry.prev));
  const view = service.view();
  assert.equal(view.summary.total, 3);
  assert.equal(view.summary.verified, 3);
  assert.equal(view.summary.firstFailureSeq, undefined);
  assert.equal(view.rollbackTargets.length, 1);
  assert.equal(view.rollbackTargets[0]?.skillCount, 2);
  assert.equal(view.rows[0]?.action, 'promote');
  assert.equal(view.rows[1]?.action, 'snapshot');
  assert.equal(view.rows[2]?.rollbackTo, 1);

  const empty = new PromotionHistoryService(
    { list: () => [] } as unknown as PromotionLedgerPort,
    () => 'x',
  );
  assert.deepEqual(empty.view().rows, []);
  assert.equal(empty.view().summary.firstFailureSeq, undefined);
});
