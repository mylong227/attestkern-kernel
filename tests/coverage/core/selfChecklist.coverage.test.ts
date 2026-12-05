/**
 * 覆盖率补测（域 D / core）：`SelfChecklist`。
 *
 * 覆盖目标：链式登记、重复 id 以最后登记为准、异步判据、验证抛错 = 不过（fail-closed）、
 * 占位符判据的 7 种标记、`assertDone` 的失败明细聚合。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SelfChecklist } from '../../../src/kernel/core/selfChecklist.ts';

test('全部判据通过：evaluate 为 pass，assertDone 正常返回', async () => {
  const checklist = new SelfChecklist()
    .criterion('a', '同步判据', () => true)
    .criterion('b', '异步判据', async () => true);
  const verdict = await checklist.evaluate();
  assert.equal(verdict.passed, true);
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.results.length, 2);
  await assert.doesNotReject(() => checklist.assertDone());
});

test('判据返回 false / 抛错 / 异步拒绝都算不过，并聚合全部失败 id', async () => {
  const checklist = new SelfChecklist()
    .criterion('falsey', '返回 false', () => false)
    .criterion('thrower', '同步抛错', () => {
      throw new Error('boom');
    })
    .criterion('rejecter', '异步拒绝', async () => {
      throw new Error('async boom');
    })
    .criterion('ok', '通过', () => true);
  const verdict = await checklist.evaluate();
  assert.equal(verdict.passed, false);
  assert.deepEqual(verdict.failures, ['falsey', 'thrower', 'rejecter']);
  assert.match(verdict.results.find((item) => item.id === 'falsey')?.reason ?? '', /false/u);
  assert.match(verdict.results.find((item) => item.id === 'thrower')?.reason ?? '', /boom/u);
  await assert.rejects(() => checklist.assertDone(), /falsey.*thrower.*rejecter/su);
});

test('重复 id 以最后登记为准', async () => {
  const checklist = new SelfChecklist()
    .criterion('dup', '旧判据', () => false)
    .criterion('dup', '新判据', () => true);
  const verdict = await checklist.evaluate();
  assert.equal(verdict.results.length, 1);
  assert.equal(verdict.results[0]?.desc, '新判据');
  assert.equal(verdict.passed, true);
});

test('noPlaceholders：7 种标记任一命中即判负，干净产物通过', async () => {
  const marks = ['TODO', 'TBD', 'FIXME', '这里是占位', '后续补', '待实现', '以后再'];
  for (const mark of marks) {
    const verdict = await new SelfChecklist().noPlaceholders(`正文 ${mark} 正文`).evaluate();
    assert.equal(verdict.passed, false, `标记 ${mark} 应判负`);
  }
  const clean = await new SelfChecklist().noPlaceholders('完成：已跑通全部测试', '产物无保留字').evaluate();
  assert.equal(clean.passed, true);
});
