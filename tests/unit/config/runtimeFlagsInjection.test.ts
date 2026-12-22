import assert from 'node:assert/strict';
import { test } from 'vitest';
import { RuntimeFlags } from '../../../src/kernel/core/runtimeFlags.ts';
import { runtimePolicyResolver } from '../../../src/kernel/config/runtimePolicyResolver.ts';
import { runtimePolicySlice } from '../../../src/kernel/config/slices/runtimePolicySlice.ts';
import { AgentLimits } from '../../../src/kernel/core/agentLimits.ts';
import { LoopGuard } from '../../../src/kernel/core/loop/loopGuard.ts';
import { PlanningDirective } from '../../../src/kernel/core/planning/taskComplexityClassifier/planningDirective.ts';

/**
 * 阶段 1 / M1 判据：运行行为由组合根注入的启动期快照决定，进程 env 变化不再暗改主循环。
 *
 * 这些测试直接构造 `RuntimeFlagsPort` 快照（不经 env），验证核心消费者只读注入值；
 * 阶段4-d-5：缺省注入（undefined）回退**确定性空表**（全部旋钮落默认口径），进程 env
 * 不再暗改主循环——嵌入方要生效旋钮请注入 flags。
 */

/** 构造一份最小快照，覆盖被测旋钮（其余取中性值）。 */
const snapshotOf = (overrides: Partial<ReturnType<typeof runtimePolicyResolver.resolve>> = {}) => {
  const base = runtimePolicyResolver.resolve({});
  return {
    trustedMemoryOnly: base.trustedMemoryOnly,
    memoryPrimerEnabled: base.memoryPrimerEnabled,
    toolExposureMode: base.toolExposureMode,
    skillBudgetChars: base.skillBudgetChars,
    repoMapEnabled: base.repoMapEnabled,
    reviewBlock: base.reviewBlock,
    contextShapersEnabled: base.contextShapersEnabled,
    planningGuardEnabled: base.planningGuardEnabled,
    loopGuardEnabled: base.loopGuardEnabled,
    loopMaxMs: base.loopMaxMs,
    loopSoftMs: base.loopSoftMs,
    maxOutputTokens: base.maxOutputTokens,
    turnTokenBudget: base.turnTokenBudget,
    softTokenBudget: base.softTokenBudget,
    contextWindow: base.contextWindow,
    provenanceGuard: base.provenanceGuard,
    int: base.int.bind(base),
    ...overrides,
  };
};

test('resolve：注入快照优先，启动时解析传入的环境值', () => {
  const injected = snapshotOf({ skillBudgetChars: 4242 });
  assert.equal(RuntimeFlags.resolve(injected).skillBudgetChars, 4242);
  // 未注入时仍读 env（夹具兼容）；用一份显式 env 构造的解析器验证等价语义。
  const fromEnv = runtimePolicyResolver.resolve({ ATTESTKERN_SKILL_BUDGET_CHARS: '9999' });
  assert.equal(fromEnv.skillBudgetChars, 9999);
});

test('AgentLimits：注入快照决定输出上限，忽略当前 env 变化', () => {
  const previous = process.env.ATTESTKERN_MAX_OUTPUT_TOKENS;
  try {
    const injected = snapshotOf({ maxOutputTokens: 1234 });
    process.env.ATTESTKERN_MAX_OUTPUT_TOKENS = '7777';
    assert.equal(AgentLimits.maxOutputTokens(injected), 1234);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_MAX_OUTPUT_TOKENS;
    else process.env.ATTESTKERN_MAX_OUTPUT_TOKENS = previous;
  }
});

test('AgentLimits：token 预算/软预算走注入快照', () => {
  const injected = snapshotOf({ turnTokenBudget: 1000, softTokenBudget: 400 });
  assert.equal(AgentLimits.tokenBudget(undefined, injected), 1000);
  // 硬预算 > 0 时软预算取硬预算的 80%（既有语义），不读快照里的 softTokenBudget。
  assert.equal(AgentLimits.softTokenBudget(undefined, injected), 800);
  // config 显式值仍优先于 env 快照。
  assert.equal(AgentLimits.tokenBudget(2500, injected), 2500);
  assert.equal(AgentLimits.softTokenBudget(2500, injected), 2000);
  // 硬预算关闭（快照 0）时，软预算才回退快照的 softTokenBudget。
  const noHard = snapshotOf({ turnTokenBudget: 0, softTokenBudget: 400 });
  assert.equal(AgentLimits.softTokenBudget(undefined, noHard), 400);
});

test('LoopGuard：注入快照决定失控检测开关与时限', () => {
  const off = snapshotOf({ loopGuardEnabled: false });
  const guardOff = LoopGuard.fromEnv(off);
  assert.equal(guardOff.observe({ toolCalls: [], ts: 0 }).kind, 'allow');

  const on = snapshotOf({ loopGuardEnabled: true, loopMaxMs: 100, loopSoftMs: 50 });
  const guardOn = LoopGuard.fromEnv(on);
  // 首次 observe 建立计时基线（ts=0），之后按注入的软/硬时限判定。
  assert.equal(guardOn.observe({ toolCalls: [], ts: 0 }).kind, 'allow');
  assert.equal(guardOn.observe({ toolCalls: [], ts: 60 }).kind, 'nudge');
  assert.equal(guardOn.observe({ toolCalls: [], ts: 100 }).kind, 'abort');
});

test('PlanningDirective：注入快照决定规划强制开关', () => {
  const previous = process.env.ATTESTKERN_PLANNING_GUARD;
  try {
    process.env.ATTESTKERN_PLANNING_GUARD = '1';
    assert.equal(PlanningDirective.enabled(snapshotOf({ planningGuardEnabled: false })), false);
    assert.equal(PlanningDirective.enabled(snapshotOf({ planningGuardEnabled: true })), true);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_PLANNING_GUARD;
    else process.env.ATTESTKERN_PLANNING_GUARD = previous;
  }
});

test('运行策略在启动时独立取值，显式 0 与缺省值区分，非法切片拒绝', () => {
  const env = {
    ATTESTKERN_LOOP_SOFT_MS: '0',
    ATTESTKERN_LOOP_MAX_MS: '100',
    ATTESTKERN_SKILL_BUDGET_CHARS: '512',
    ATTESTKERN_TURN_TOKEN_BUDGET: '128',
    ATTESTKERN_TURN_SOFT_TOKEN_BUDGET: '0',
  };
  const first = runtimePolicyResolver.resolve(env);
  env.ATTESTKERN_LOOP_MAX_MS = '200';
  env.ATTESTKERN_SKILL_BUDGET_CHARS = '128';
  env.ATTESTKERN_TURN_TOKEN_BUDGET = '0';
  const second = runtimePolicyResolver.resolve(env);
  assert.equal(first.loopSoftMs, 0);
  assert.equal(first.loopMaxMs, 100);
  assert.equal(second.loopMaxMs, 200);
  assert.equal(first.skillBudgetChars, 512);
  assert.equal(second.skillBudgetChars, 128);
  assert.equal(AgentLimits.softTokenBudget(undefined, first), 102);
  assert.equal(AgentLimits.softTokenBudget(undefined, second), 0);
  for (const invalid of [{ loopMaxMs: -1 }, { skillBudgetChars: 1.5 }, { contextWindow: '8' }, { extra: 1 }]) {
    assert.equal(runtimePolicySlice.tryParse(invalid), undefined);
  }
});
