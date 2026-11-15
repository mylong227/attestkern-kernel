/**
 * 单元测试：问题拆分质量基准（R10/B1）。
 *
 * 口径锁定：
 *  - 好计划恒为 1 分且零覆盖缺口 / 零冗余 / 零依赖违规；
 *  - 缺 key / 超量 / 依赖倒置三类坏计划分别命中对应判据；
 *  - 重复 id、未知依赖、自依赖、结构不合法一律 fail-closed（score=0 + 机读问题码）。
 */
import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';

import {
  DecompositionBench,
  type DecompositionIssueCode,
  type DecompositionPlan,
  type DecompositionSpec,
  type DecompositionStep,
} from '../../src/kernel/eval/decompositionBench.ts';

const SPEC: DecompositionSpec = {
  requiredKeys: ['spec', 'schema', 'impl', 'tests', 'review'],
  dependencyEdges: [
    { from: 'spec', to: 'schema' },
    { from: 'schema', to: 'impl' },
    { from: 'impl', to: 'tests' },
    { from: 'impl', to: 'review' },
  ],
  maxSteps: 6,
};

/** 造一步（标题只用于人读，不参与评分）。 */
const step = (id: string, dependsOn?: readonly string[]): DecompositionStep =>
  dependsOn === undefined
    ? { id, title: `step ${id}` }
    : { id, title: `step ${id}`, dependsOn };

/** 恰好覆盖全部 required key 的最小好计划。 */
const corePlan = (): DecompositionPlan => ({
  steps: [step('spec'), step('schema', ['spec']), step('impl', ['schema']), step('tests', ['impl']), step('review', ['impl'])],
});

/** 一份固定的 7 步计划（maxSteps=6 ⇒ 1 步冗余）。 */
const redundantPlan = (): DecompositionPlan => ({
  steps: [
    step('spec'),
    step('schema', ['spec']),
    step('impl', ['schema']),
    step('tests', ['impl']),
    step('review', ['impl']),
    step('polish', ['review']),
    step('docs', ['spec']),
  ],
});

/** 依赖倒置：impl 排在 schema 之前。 */
const invertedPlan = (): DecompositionPlan => ({
  steps: [
    step('spec'),
    step('impl', ['schema']),
    step('schema', ['spec']),
    step('tests', ['impl']),
    step('review', ['impl']),
  ],
});

/** 取问题码集合（失败用例的可读断言）。 */
const issueCodes = (plan: unknown, spec: unknown = SPEC): readonly DecompositionIssueCode[] =>
  DecompositionBench.score(plan, spec).details.issues.map((issue) => issue.code);

const GOOD_PLANS: readonly DecompositionPlan[] = [
  corePlan(),
  {
    steps: [
      step('spec'),
      step('schema', ['spec']),
      step('impl', ['schema']),
      step('tests', ['impl']),
      step('review', ['impl']),
      step('docs', ['spec']),
    ],
  },
  {
    steps: [
      step('spec'),
      step('schema', ['spec']),
      step('impl', ['schema']),
      step('review', ['impl']),
      step('docs', ['spec']),
      step('tests', ['impl']),
    ],
  },
  {
    steps: [
      step('spec'),
      step('docs', ['spec']),
      step('schema', ['spec']),
      step('impl', ['schema']),
      step('review', ['impl']),
      step('tests', ['impl']),
    ],
  },
  {
    steps: [step('spec'), step('schema'), step('impl'), step('tests'), step('review')],
  },
];

describe('DecompositionBench.score：好计划', () => {
  it('恰好覆盖 required key 的计划得 1 分且零违规', () => {
    const verdict = DecompositionBench.score(corePlan(), SPEC);
    expect(verdict.details.ok).toBe(true);
    expect(verdict.coverage).toBe(1);
    expect(verdict.redundancy).toBe(0);
    expect(verdict.orderViolations).toBe(0);
    expect(verdict.score).toBe(1);
    assert.deepEqual(verdict.details.missingKeys, []);
    assert.deepEqual(verdict.details.excessStepIds, []);
    assert.deepEqual(verdict.details.orderViolationEdges, []);
    assert.deepEqual(verdict.details.unmetEdges, []);
    assert.deepEqual(verdict.details.issues, []);
  });

  it('五种合法变体（含可选 docs 步、无 dependsOn）都得 1 分', () => {
    for (const plan of GOOD_PLANS) {
      const verdict = DecompositionBench.score(plan, SPEC);
      assert.equal(verdict.score, 1, `plan=${JSON.stringify(plan)}`);
      assert.equal(verdict.orderViolations, 0);
      assert.deepEqual(verdict.details.missingKeys, []);
      assert.deepEqual(verdict.details.excessStepIds, []);
    }
  });

  it('同输入同输出（确定性，可逐字节比较回执）', () => {
    const first = DecompositionBench.score(invertedPlan(), SPEC);
    const second = DecompositionBench.score(invertedPlan(), SPEC);
    assert.deepEqual(first, second);
  });
});

describe('DecompositionBench.score：坏计划判据', () => {
  it('缺 key：coverage < 1，missingKeys 逐条列出，得分低于 1', () => {
    const plan: DecompositionPlan = {
      steps: [step('spec'), step('schema', ['spec']), step('impl', ['schema']), step('tests', ['impl'])],
    };
    const verdict = DecompositionBench.score(plan, SPEC);
    expect(verdict.details.ok).toBe(true);
    expect(verdict.coverage).toBe(0.8);
    assert.deepEqual(verdict.details.missingKeys, ['review']);
    expect(verdict.score).toBeLessThan(1);
    // 缺 key 同时让 impl -> review 这条规格边端点缺失。
    assert.deepEqual(verdict.details.unmetEdges, [{ from: 'impl', to: 'review' }]);
  });

  it('冗余步骤：redundancy > 0，excessStepIds 逐条列出，得分低于 1', () => {
    const verdict = DecompositionBench.score(redundantPlan(), SPEC);
    expect(verdict.details.ok).toBe(true);
    expect(verdict.redundancy).toBeGreaterThan(0);
    assert.deepEqual(verdict.details.excessStepIds, ['docs']);
    assert.equal(verdict.coverage, 1);
    assert.equal(verdict.score, 0.9);
  });

  it('依赖倒置：orderViolations 计数并逐条给出倒置边', () => {
    const verdict = DecompositionBench.score(invertedPlan(), SPEC);
    expect(verdict.details.ok).toBe(true);
    assert.equal(verdict.orderViolations, 1);
    assert.deepEqual(verdict.details.orderViolationEdges, [{ from: 'schema', to: 'impl' }]);
    assert.equal(verdict.coverage, 1);
    assert.equal(verdict.score, 0.8);
  });
});

describe('DecompositionBench.score：fail-closed', () => {
  it('重复 step id：拒评（score=0 + DUPLICATE_STEP_ID）', () => {
    const verdict = DecompositionBench.score(
      { steps: [step('spec'), step('spec')] },
      SPEC,
    );
    expect(verdict.details.ok).toBe(false);
    expect(verdict.score).toBe(0);
    expect(issueCodes({ steps: [step('spec'), step('spec')] })).toContain('DUPLICATE_STEP_ID');
  });

  it('未知依赖：拒评（UNKNOWN_DEPENDENCY）', () => {
    expect(issueCodes({ steps: [step('spec'), step('schema', ['nope'])] })).toContain(
      'UNKNOWN_DEPENDENCY',
    );
  });

  it('自依赖：拒评（SELF_DEPENDENCY）', () => {
    expect(issueCodes({ steps: [step('spec', ['spec'])] })).toContain('SELF_DEPENDENCY');
  });

  it('结构不合法：计划缺 title / 规格 maxSteps 非正 ⇒ PLAN_SHAPE_INVALID / SPEC_MAX_STEPS_INVALID', () => {
    expect(issueCodes({ steps: [{ id: 'spec' }] })).toContain('PLAN_SHAPE_INVALID');
    expect(issueCodes(corePlan(), { ...SPEC, maxSteps: 0 })).toContain(
      'SPEC_MAX_STEPS_INVALID',
    );
    expect(
      DecompositionBench.score(corePlan(), { ...SPEC, maxSteps: 0 }).details.ok,
    ).toBe(false);
    expect(issueCodes(corePlan(), { ...SPEC, requiredKeys: [] })).toContain(
      'SPEC_REQUIRED_KEYS_EMPTY',
    );
  });

  it('aliases：真实命名（1-读取配置 / 2-定义模式）经别名映射后覆盖与顺序仍为满分', () => {
    const aliased: DecompositionSpec = {
      requiredKeys: ['spec', 'impl'],
      dependencyEdges: [{ from: 'spec', to: 'impl' }],
      maxSteps: 3,
      aliases: { spec: ['1-读取配置'], impl: ['2-定义模式'] },
    };
    const plan: DecompositionPlan = {
      steps: [step('1-读取配置'), step('2-定义模式', ['1-读取配置'])],
    };
    const verdict = DecompositionBench.score(plan, aliased);
    expect(verdict.details.ok).toBe(true);
    expect(verdict.coverage).toBe(1);
    expect(verdict.score).toBe(1);
    expect(verdict.orderViolations).toBe(0);
  });

  it('aliases 不匹配时仍按缺失处理（不会把任意 id 当覆盖）', () => {
    const aliased: DecompositionSpec = {
      requiredKeys: ['impl'],
      dependencyEdges: [],
      maxSteps: 3,
      aliases: { impl: ['2-定义模式'] },
    };
    const verdict = DecompositionBench.score({ steps: [step('随意步骤')] }, aliased);
    expect(verdict.coverage).toBe(0);
    expect(verdict.details.missingKeys).toEqual(['impl']);
  });
});
