/**
 * 覆盖补测：`adapters/plan/memoryPlan.ts`（会话级内存计划态）。
 *
 * 生命周期：drafting → presented → approved / rejected；重点覆盖「已批准且步骤集合未变
 * 保持 approved」（F14），以及无计划态时 present/decide 的空操作。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MemoryPlan } from '../../../../src/kernel/adapters/plan/memoryPlan.ts';

test('初始态为 null；present/decide 在无计划时是空操作', () => {
  const plan = new MemoryPlan();
  assert.equal(plan.name, 'memory');
  assert.equal(plan.get(), null);
  plan.present();
  plan.decide('approve');
  plan.decide('reject');
  assert.equal(plan.get(), null);
});

test('write：内部拷贝步骤数组，状态回 drafting，title 原样保存', () => {
  const plan = new MemoryPlan();
  const steps = [{ description: 'a' }, { description: 'b', status: 'pending' as const }];
  plan.write({ title: '标题', steps });
  const state = plan.get();
  assert.equal(state?.title, '标题');
  assert.deepEqual(state?.steps, steps);
  assert.notEqual(state?.steps, steps, '必须拷贝，防外部突变');
  assert.equal(state?.status, 'drafting');
  assert.equal(state?.presentedAt, undefined);
});

test('present：记录状态与呈现时间戳；重复 present 刷新时间戳', () => {
  const plan = new MemoryPlan();
  plan.write({ steps: [{ description: 'a' }] });
  plan.present();
  const first = plan.get();
  assert.equal(first?.status, 'presented');
  assert.equal(typeof first?.presentedAt, 'string');
  assert.match(String(first?.presentedAt), /^\d{4}-\d{2}-\d{2}T/);

  plan.present();
  const second = plan.get();
  assert.equal(second?.status, 'presented');
  assert.equal(typeof second?.presentedAt, 'string');
});

test('decide：approve ⇒ approved；reject ⇒ rejected', () => {
  const plan = new MemoryPlan();
  plan.write({ steps: [{ description: 'a' }] });
  plan.present();
  plan.decide('approve');
  assert.equal(plan.get()?.status, 'approved');
  plan.decide('reject');
  assert.equal(plan.get()?.status, 'rejected');
});

test('已批准 + 步骤描述逐字未变（仅 status 回填）⇒ 保持 approved，presentedAt 保留', () => {
  const plan = new MemoryPlan();
  plan.write({ title: 't', steps: [{ description: 'a' }, { description: 'b' }] });
  plan.present();
  plan.decide('approve');
  const before = plan.get();
  assert.equal(before?.status, 'approved');

  plan.write({
    title: 't',
    steps: [
      { description: 'a', status: 'done' },
      { description: 'b', status: 'pending' },
    ],
  });
  const after = plan.get();
  assert.equal(after?.status, 'approved');
  assert.equal(after?.presentedAt, before?.presentedAt);
  assert.deepEqual(after?.steps, [
    { description: 'a', status: 'done' },
    { description: 'b', status: 'pending' },
  ]);
});

test('已批准 → 步骤集合变化（数量 / 描述 / 顺序）⇒ 回落 drafting 且不保留 presentedAt', () => {
  const cases = [
    [{ description: 'a' }],
    [{ description: 'a' }, { description: 'b' }, { description: 'c' }],
    [{ description: 'b' }, { description: 'a' }],
    [{ description: 'a2' }, { description: 'b' }],
  ];
  for (const steps of cases) {
    const plan = new MemoryPlan();
    plan.write({ steps: [{ description: 'a' }, { description: 'b' }] });
    plan.present();
    plan.decide('approve');
    plan.write({ steps });
    const state = plan.get();
    assert.equal(state?.status, 'drafting', JSON.stringify(steps));
    assert.equal(state?.presentedAt, undefined);
  }
});

test('非 approved 态（drafting / presented / rejected）改写 ⇒ 一律回 drafting', () => {
  const plan = new MemoryPlan();
  plan.write({ steps: [{ description: 'a' }] });
  plan.write({ steps: [{ description: 'a' }] });
  assert.equal(plan.get()?.status, 'drafting');

  plan.present();
  plan.write({ steps: [{ description: 'a' }] });
  assert.equal(plan.get()?.status, 'drafting');

  plan.present();
  plan.decide('reject');
  plan.write({ steps: [{ description: 'a' }] });
  assert.equal(plan.get()?.status, 'drafting');
});

test('approved 但原态没有 presentedAt ⇒ 不伪造该字段', () => {
  const plan = new MemoryPlan();
  plan.write({ steps: [{ description: 'a' }] });
  // 直接置为 approved（绕过 present）：经 decide 需要呈现态，但 decide 本身不要求。
  plan.decide('approve');
  assert.equal(plan.get()?.status, 'approved');
  plan.write({ steps: [{ description: 'a', status: 'done' }] });
  const state = plan.get();
  assert.equal(state?.status, 'approved');
  assert.equal(state?.presentedAt, undefined);
});
