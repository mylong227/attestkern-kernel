/** 目标达成判定的严格首词解析（2026-11-07 审计 P1-56 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { GoalChecker } from '../../src/kernel/autonomy/goalChecker.ts';

test('parseAchieved：只认以 YES 开头的回答（理由里出现 YES 不算）', () => {
  assert.equal(GoalChecker.parseAchieved('YES，测试全绿'), true);
  assert.equal(GoalChecker.parseAchieved('YES'), true);
  assert.equal(GoalChecker.parseAchieved('NO，还差一步'), false);
  // 旧实现的子串匹配会把下面这些误判为达成。
  assert.equal(GoalChecker.parseAchieved('前序产出提到 "YES" 但任务未完成：NO'), false);
  assert.equal(GoalChecker.parseAchieved('理由：文档里写了 YES 字样'), false);
  assert.equal(GoalChecker.parseAchieved(''), false);
});

test('parseAchieved：首行否定修饰仍判未达成（保守）', () => {
  assert.equal(GoalChecker.parseAchieved('YES, not fully done'), false);
  assert.equal(GoalChecker.parseAchieved('YES但尚未完成'), false);
});
