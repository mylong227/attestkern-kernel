/** 正则灾难性回溯预筛（2026-11-07 审计 P1-30 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReDoSScreen } from '../../src/kernel/util/reDoSScreen.ts';

test('结构扫描区分后顾断言、转义字符类和非量词花括号', () => {
  for (const pattern of ['(?<=prefix)word', '(?<!prefix)word', '[a\\]b]+', '(word){literal}', '(?<missing']) {
    assert.equal(ReDoSScreen.inspect(pattern).safe, true, pattern);
  }
});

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
test('ReDoS 预筛：非捕获/嵌套分组不得绕过（2026-12-12 CR5）', () => {
  for (const pattern of ['(?:(a+))+$', '((a+))+', '(?:(a|aa))+', '(?<g>(a+))+', '(a+)+$', '(?:a*)*b', '(a{2,}){3,}', '(a|aa)+', '(\\w+)\\1+']) {
    assert.equal(ReDoSScreen.inspect(pattern).safe, false, `应拒绝：${pattern}`);
  }
});

test('ReDoS 预筛：结构扫描不误伤（字符类/转义/非量词化分组/可选）', () => {
  for (const pattern of [
    'function\\s+\\w+',
    'TODO|FIXME',
    '^\\s*import\\s',
    'a+b*c?',
    '(ab)+',
    '(\\d{4})-(\\d{2})',
    '(?<year>\\d{4})-(?<month>\\d{2})',
    '[+*{(]+',
    '\\(a+\\)+',
    'a+(b|c)',
  ]) {
    assert.equal(ReDoSScreen.inspect(pattern).safe, true, `应放行：${pattern}`);
  }
});
