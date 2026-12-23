/**
 * 覆盖率补测（域 D / skill）：`SkillActivationPlanner`。
 *
 * 覆盖目标：相关性稳定排序、渲染文本归一化去重、独占资源冲突取舍、
 * tag 高重叠冲突记录、字符预算背包裁剪（含「先遇到贵项」的次优序列）、
 * 空资源的短路与无 tag 的零重叠口径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { Skill } from '../../../src/contracts/ports/skill/skill.ts';
import { SkillActivationPlanner } from '../../../src/kernel/context/skillActivationPlanner.ts';
import type { SkillActivationCandidate } from '../../../src/kernel/context/skillActivationPlanner.ts';

/** 造一条技能（只填规划器读取的字段）。 */
const skillOf = (
  name: string,
  extra: Partial<Pick<Skill, 'tags' | 'resources' | 'exclusive'>> = {},
): Skill => ({
  name,
  description: `${name} desc`,
  instructions: `${name} instructions`,
  ...extra,
});

/** 造一条候选。 */
const candidateOf = (
  skill: Skill,
  relevance: number,
  rendered: string = `${skill.name} rendered`,
): SkillActivationCandidate => ({ skill, rendered, relevance });

test('按相关性降序并稳定排序，同名相关性按名称字典序', () => {
  const planner = new SkillActivationPlanner();
  const plan = planner.plan([
    candidateOf(skillOf('low'), 1),
    candidateOf(skillOf('b-high'), 5),
    candidateOf(skillOf('a-high'), 5),
  ]);
  assert.deepEqual(
    plan.kept.map((entry) => entry.skill.name),
    ['a-high', 'b-high', 'low'],
  );
  assert.equal(plan.dropped.length, 0);
  assert.equal(plan.duplicates, 0);
});

test('渲染文本归一化后重复 ⇒ 只留第一条并计数', () => {
  const planner = new SkillActivationPlanner();
  const plan = planner.plan([
    candidateOf(skillOf('first'), 9, 'alpha   beta'),
    candidateOf(skillOf('second'), 8, ' alpha beta '),
  ]);
  assert.deepEqual(plan.kept.map((entry) => entry.skill.name), ['first']);
  assert.deepEqual(plan.dropped.map((entry) => entry.skill.name), ['second']);
  assert.equal(plan.duplicates, 1);
});

test('独占资源冲突：保留相关性更高的技能并记录资源重叠', () => {
  const planner = new SkillActivationPlanner();
  const plan = planner.plan([
    candidateOf(skillOf('browser-a', { exclusive: true, resources: ['Browser'] }), 9),
    candidateOf(skillOf('browser-b', { exclusive: true, resources: ['browser'] }), 8),
  ]);
  assert.deepEqual(plan.kept.map((entry) => entry.skill.name), ['browser-a']);
  assert.equal(plan.conflicts.length, 1);
  const conflict = plan.conflicts[0];
  assert.equal(conflict?.a, 'browser-a');
  assert.equal(conflict?.b, 'browser-b');
  assert.deepEqual(conflict?.resources, ['browser']);
  assert.equal(conflict?.overlap, 0);

  // 非独占技能不参与强制取舍。
  const shared = planner.plan([
    candidateOf(skillOf('plain-a', { resources: ['browser'] }), 9),
    candidateOf(skillOf('plain-b', { resources: ['browser'] }), 8),
  ]);
  assert.equal(shared.kept.length, 2);
  // 非独占共享资源也作为冲突记录（conflictsOf 的口径）。
  assert.ok(shared.conflicts.some((entry) => entry.resources.length > 0));
});

test('tag 高重叠（Jaccard ≥ 0.8）在保留集里记为冲突；无 tag 不误报', () => {
  const planner = new SkillActivationPlanner();
  const plan = planner.plan([
    candidateOf(skillOf('a', { tags: ['x', 'y', 'z'] }), 9),
    candidateOf(skillOf('b', { tags: ['x', 'y', 'z'] }), 8),
    candidateOf(skillOf('c'), 7),
  ]);
  const pair = plan.conflicts.find((entry) => entry.a === 'a' && entry.b === 'b');
  assert.equal(pair?.overlap, 1);
  assert.equal(plan.conflicts.filter((entry) => entry.a === 'c' || entry.b === 'c').length, 0);
});

test('预算裁剪：背包选总价值更高的组合，而不是先遇到的贵项', () => {
  // 预算 6：贵项（weight 6, value 5）与两项（weight 3+3, value 4+4=8）竞争，应选后者。
  const planner = new SkillActivationPlanner(6);
  const plan = planner.plan([
    candidateOf(skillOf('expensive'), 5, '123456'),
    candidateOf(skillOf('cheap-1'), 4, '123'),
    candidateOf(skillOf('cheap-2'), 4, '456'),
  ]);
  assert.deepEqual(plan.kept.map((entry) => entry.skill.name), ['cheap-1', 'cheap-2']);
  assert.deepEqual(plan.dropped.map((entry) => entry.skill.name), ['expensive']);

  // 全部装不下 ⇒ atLeastOne 保留价值最高的一项（可能超预算）。
  const tight = new SkillActivationPlanner(1).plan([candidateOf(skillOf('big'), 7, '123456')]);
  assert.deepEqual(tight.kept.map((entry) => entry.skill.name), ['big']);

  // 空渲染文本（归一化后权重 0）不崩：至少保留一条。
  const empty = new SkillActivationPlanner().plan([
    candidateOf(skillOf('blank'), 1, '   '),
    candidateOf(skillOf('normal'), 2, 'text'),
  ]);
  assert.ok(empty.kept.length >= 1);
});

test('a 侧无资源时 sharedResources 短路为空数组', () => {
  const planner = new SkillActivationPlanner();
  const plan = planner.plan([
    candidateOf(skillOf('no-resource'), 9),
    candidateOf(skillOf('has-resource', { resources: ['browser'] }), 8),
  ]);
  assert.equal(plan.kept.length, 2);
  assert.equal(plan.conflicts.length, 0);
});
