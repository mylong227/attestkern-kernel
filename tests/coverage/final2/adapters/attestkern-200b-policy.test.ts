/**
 * cov-200b / policy 残余缺口：词法分析对「悬空负号 / 数字标记」的兜底与报错。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Parser } from '../../../../src/kernel/adapters/policy/safePolicyEvaluator/parser.ts';

test('Parser.tokenize：悬空负号按非法字符报错（数字分支不成立后落到兜底）', () => {
  assert.throws(() => Parser.tokenize('a -'), /无法识别的字符/u);
  assert.throws(() => Parser.tokenize('a @'), /无法识别的字符/u);
});
