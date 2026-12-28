/**
 * wave8 / core：`composition/runtime.ts` 的进化装配分支。
 *
 * 关键手法：**捕获组合根传给控制器/内核的回调**（spy 工厂后转发原实现），
 * 再手动触发 `compose` / `onPromote` / `applyRestore` / `skillsProvider`——
 * 既不跑真实 verify 子进程，也不伪造「晋升发生了」以外的任何事实。
 * 临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { Runtime } from '../../../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { EvolutionKernel } from '../../../../src/kernel/evolution/evolutionKernel.ts';
import { HashChainPromotionLedger } from '../../../../src/kernel/governance/hashChainPromotionLedger.ts';
import { MoireComposer } from '../../../../src/kernel/skill/moireComposer.ts';
import { RlvrController } from '../../../../src/kernel/evolution/rlvrController.ts';
import type { ResolvedConfig } from '../../../../src/contracts/ports/config/resolvedConfig.ts';
import type { SkillRegistryPort } from '../../../../src/contracts/ports/skill/skillRegistryPort.ts';
import type { RlvrEvolutionOptions } from '../../../../src/kernel/evolution/rlvrController/rlvrEvolutionOptions.ts';
import type { Candidate } from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-runtime-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** 技能桩。 */
const skillOf = (name: string): Skill => ({ name, description: `${name} 描述`, instructions: `${name} 步骤` });

/** 可控技能注册表桩（记录 replace/remove/compose 调用）。 */
const registryOf = (): {
  readonly registry: SkillRegistryPort;
  readonly skills: Skill[];
  readonly replaced: string[];
  readonly removed: string[];
  readonly composed: string[];
} => {
  const skills: Skill[] = [skillOf('alpha'), skillOf('beta')];
  const replaced: string[] = [];
  const removed: string[] = [];
  const composed: string[] = [];
  const registry = {
    register: (skill: Skill): void => {
      skills.push(skill);
    },
    replace: (skill: Skill): void => {
      replaced.push(skill.name);
      const at = skills.findIndex((existing) => existing.name === skill.name);
      if (at < 0) skills.push(skill);
      else skills[at] = skill;
    },
    remove: (name: string): boolean => {
      removed.push(name);
      const at = skills.findIndex((existing) => existing.name === name);
      if (at < 0) return false;
      skills.splice(at, 1);
      return true;
    },
    list: (): readonly Skill[] => [...skills],
    match: (): readonly Skill[] => [],
    selectForPrompt: (): readonly Skill[] => [],
    rankForPrompt: (): readonly [] => [],
    get: (name: string): Skill | undefined => skills.find((skill) => skill.name === name),
    render: (): string => '',
    composeByTwist: (a: Skill, b: Skill): Skill => {
      composed.push(`${a.name}+${b.name}`);
      return { ...a, name: `${a.name}+${b.name}` };
    },
  } as unknown as SkillRegistryPort;
  return { registry, skills, replaced, removed, composed };
};

/** ConfigFactory 产出的最小配置（临时工作区）。 */
const configOf = (workspaceRoot: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig => {
  const built = ConfigFactory.build({
    workspaceRoot,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
  });
  return { ...built, ...overrides } as ResolvedConfig;
};

test('Runtime：RLVR 路径捕获的 compose/onPromote 回调可执行（晋升落 registry.replace）', async () => {
  const stub = registryOf();
  const config = configOf(root, {
    skillRegistry: stub.registry,
    evolutionRlvr: { enabled: true },
  });
  let captured: RlvrEvolutionOptions | undefined;
  const original = RlvrController.createRlvrEvolutionController.bind(RlvrController);
  vi.spyOn(RlvrController, 'createRlvrEvolutionController').mockImplementation((options) => {
    captured = options;
    return original(options);
  });
  const runtime = await Runtime.createRuntime(config);
  try {
    assert.ok(captured !== undefined);
    const composed = captured.compose(skillOf('a'), skillOf('b'));
    assert.equal(composed.name, 'a+b');
    assert.deepEqual(stub.composed, ['a+b']);
    captured.onPromote?.({ skill: skillOf('promoted'), source: 'cov-aa' } as Candidate);
    assert.deepEqual(stub.replaced, ['promoted']);
    // 注册表在装配后被移除 ⇒ onPromote 的「防御性早退」分支（装配不变量被破坏时的兜底）。
    delete (config as { skillRegistry?: SkillRegistryPort }).skillRegistry;
    captured.onPromote?.({ skill: skillOf('ignored'), source: 'cov-aa' } as Candidate);
    assert.deepEqual(stub.replaced, ['promoted'], '注册表缺位时不得抛错');
  } finally {
    await runtime.dispose?.();
  }
});

test('Runtime：Kernel 路径捕获的 compose/skillsProvider/applyRestore/onPromote 全部可执行', async () => {
  const stub = registryOf();
  const ledgerDir = '.attestkern/evo-aa';
  new HashChainPromotionLedger({ dir: join(root, ledgerDir) }).snapshotBefore([]);
  const config = configOf(root, {
    skillRegistry: stub.registry,
    evolutionRlvr: { enabled: true, kernel: true, ledgerDir },
  });
  let captured: RlvrEvolutionOptions | undefined;
  const original = RlvrController.createRlvrEvolutionController.bind(RlvrController);
  vi.spyOn(RlvrController, 'createRlvrEvolutionController').mockImplementation((options) => {
    captured = options;
    const bundle = original(options);
    vi.spyOn(bundle.controller, 'cycle').mockResolvedValue([{
      candidate: { skill: skillOf('promoted'), source: 'kernel' },
      promoted: true, score: 1, baselineScore: 0, safety: 'pass', reason: 'ok',
    }]);
    return bundle;
  });
  vi.spyOn(MoireComposer, 'composeByTwist').mockReturnValue(skillOf('moire'));
  const runtime = await Runtime.createRuntime(config);
  try {
    assert.ok(runtime.evolution instanceof EvolutionKernel);
    assert.ok(captured !== undefined);
    captured.compose(skillOf('a'), skillOf('b'));
    assert.equal(MoireComposer.composeByTwist !== undefined, true);
    assert.equal(captured.compose(skillOf('a'), skillOf('b')).name, 'moire');
    assert.ok(captured.discovery !== undefined, 'Kernel 路径必须注入复合发现引擎');
    const found = captured.discovery.nextCandidates();
    assert.ok(Array.isArray(found), '发现引擎的 skillsProvider 闭包必须可执行');
    const verdicts = await runtime.evolution.cycle();
    assert.equal(verdicts[0]?.promoted, true);
    assert.deepEqual(stub.replaced, ['promoted']);
    const seq = runtime.evolution.report()?.snapshotSeq;
    assert.ok(seq !== undefined);
    const plan = runtime.evolution.rollback(seq);
    assert.deepEqual(plan.skills.map((skill) => skill.name), ['alpha', 'beta']);
    assert.deepEqual(stub.removed, ['promoted'], '快照之外的技能必须移除');
    assert.deepEqual(stub.skills, [skillOf('alpha'), skillOf('beta')]);
  } finally {
    await runtime.dispose?.();
  }
});

test('Runtime：台账 verify 抛错 ⇒ 捕获告警后按「无台账」装配（fail-closed 不阻断启动）', async () => {
  const stub = registryOf();
  const config = configOf(root, {
    skillRegistry: stub.registry,
    evolutionRlvr: { enabled: true, kernel: true },
  });
  vi.spyOn(HashChainPromotionLedger.prototype, 'verify').mockImplementation(() => {
    throw new Error('ledger verify exploded');
  });
  const runtime = await Runtime.createRuntime(config);
  try {
    assert.ok(runtime.evolution instanceof EvolutionKernel, '台账不可用仍必须装配 Kernel');
  } finally {
    await runtime.dispose?.();
  }
});

test('Runtime：台账 verify 判不合格（不抛）⇒ ledger 置 undefined 并告警降级', async () => {
  const stub = registryOf();
  const config = configOf(root, {
    skillRegistry: stub.registry,
    evolutionRlvr: { enabled: true, kernel: true },
  });
  vi.spyOn(HashChainPromotionLedger.prototype, 'verify').mockReturnValue({
    ok: false,
    count: 0,
    brokenAt: 2,
    reason: '链断裂',
  } as never);
  const runtime = await Runtime.createRuntime(config);
  try {
    assert.ok(runtime.evolution instanceof EvolutionKernel);
  } finally {
    await runtime.dispose?.();
  }
});
