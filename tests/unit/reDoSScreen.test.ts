/** 正则灾难性回溯预筛（2026-11-07 审计 P1-30 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReDoSScreen } from '../../src/kernel/util/reDoSScreen.ts';

test('ReDoSScreen：经典爆炸形态被拒', () => {
  for (const pattern of ['(a+)+$', '(?:a*)*b', '(a{2,}){3,}', '(a|aa)+', '(\\w+)\\1+']) {
    const verdict = ReDoSScreen.inspect(pattern);
    assert.equal(verdict.safe, false, `应拒绝：${pattern}`);
  }
  const tooLong = ReDoSScreen.inspect('a'.repeat(501));
  assert.equal(tooLong.safe, false);
});

test('ReDoSScreen：常规模式放行（不误伤）', () => {
  for (const pattern of ['function\\s+\\w+', 'TODO|FIXME', '^\\s*import\\s', 'a+b*c?']) {
    assert.equal(ReDoSScreen.inspect(pattern).safe, true, `应放行：${pattern}`);
  }
});
