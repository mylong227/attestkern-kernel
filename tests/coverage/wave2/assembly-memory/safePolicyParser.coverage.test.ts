/**
 * 覆盖补测：`adapters/policy/safePolicyEvaluator/parser.ts`（策略表达式词法 + 递归下降）。
 *
 * 纯语法层，无 IO、无时钟：把 tokenize 的每个分支与 parse 的优先级/错误分支全部走一遍。
 * 已知不可达：`parseOperand` 末尾的兜底 `throw`（前面 `if` 已穷尽 `Tok['k']` 全部取值），
 * 故本文件不追求该行覆盖，只如实登记。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Parser } from '../../../../src/kernel/adapters/policy/safePolicyEvaluator/parser.ts';

const parseOf = (source: string) => new Parser(Parser.tokenize(source)).parse();

test('tokenize：空白 / 括号 / 字符串 / 比较符 / 数字 / 关键字 / 标识符', () => {
  assert.deepEqual(Parser.tokenize(' \t\r\n'), []);
  assert.deepEqual(Parser.tokenize('()'), [{ k: 'lparen' }, { k: 'rparen' }]);
  assert.deepEqual(Parser.tokenize('"a b" \'c\''), [
    { k: 'str', v: 'a b' },
    { k: 'str', v: 'c' },
  ]);
  assert.deepEqual(Parser.tokenize('a == 1 != 2 ~ 3 in 4'), [
    { k: 'ident', v: 'a' },
    { k: 'op', v: '==' },
    { k: 'num', v: 1 },
    { k: 'op', v: '!=' },
    { k: 'num', v: 2 },
    { k: 'op', v: '~' },
    { k: 'num', v: 3 },
    { k: 'op', v: 'in' },
    { k: 'num', v: 4 },
  ]);
  assert.deepEqual(Parser.tokenize('-3.5 0 12'), [
    { k: 'num', v: -3.5 },
    { k: 'num', v: 0 },
    { k: 'num', v: 12 },
  ]);
  assert.deepEqual(Parser.tokenize('true false and or not x_1'), [
    { k: 'bool', v: true },
    { k: 'bool', v: false },
    { k: 'and' },
    { k: 'or' },
    { k: 'not' },
    { k: 'ident', v: 'x_1' },
  ]);
});

test('tokenize：非法输入 fail-closed（未闭合字符串 / 非法数字 / 未知字符）', () => {
  assert.throws(() => Parser.tokenize('"unterminated'), /字符串未闭合/);
  assert.throws(() => Parser.tokenize("'unterminated"), /字符串未闭合/);
  assert.throws(() => Parser.tokenize('1..2'), /非法数字/);
  assert.throws(() => Parser.tokenize('@'), /无法识别的字符/);
  assert.throws(() => Parser.tokenize('#'), /无法识别的字符/);
});

test('parse：空表达式恒真；单操作数 / 字面量 / 括号子表达式', () => {
  assert.deepEqual(new Parser([]).parse(), { t: 'val', v: true });
  assert.deepEqual(parseOf('flag'), { t: 'ident', name: 'flag' });
  assert.deepEqual(parseOf('42'), { t: 'val', v: 42 });
  assert.deepEqual(parseOf('-1.5'), { t: 'val', v: -1.5 });
  assert.deepEqual(parseOf('"text"'), { t: 'val', v: 'text' });
  assert.deepEqual(parseOf('true'), { t: 'val', v: true });
  assert.deepEqual(parseOf('(a)'), { t: 'ident', name: 'a' });
});

test('parse：or → and → not → 比较 的优先级与左结合', () => {
  assert.deepEqual(parseOf('a == 1'), {
    t: 'cmp',
    op: '==',
    l: { t: 'ident', name: 'a' },
    r: { t: 'val', v: 1 },
  });
  assert.deepEqual(parseOf('a != b'), {
    t: 'cmp',
    op: '!=',
    l: { t: 'ident', name: 'a' },
    r: { t: 'ident', name: 'b' },
  });
  assert.deepEqual(parseOf('a ~ b'), {
    t: 'cmp',
    op: '~',
    l: { t: 'ident', name: 'a' },
    r: { t: 'ident', name: 'b' },
  });
  assert.deepEqual(parseOf('a in b'), {
    t: 'cmp',
    op: 'in',
    l: { t: 'ident', name: 'a' },
    r: { t: 'ident', name: 'b' },
  });
  // or 的左结合：a or b or c ⇒ or(or(a,b),c)
  assert.deepEqual(parseOf('a or b or c'), {
    t: 'or',
    l: { t: 'or', l: { t: 'ident', name: 'a' }, r: { t: 'ident', name: 'b' } },
    r: { t: 'ident', name: 'c' },
  });
  // and 优先级高于 or：a or b and c ⇒ or(a, and(b,c))
  assert.deepEqual(parseOf('a or b and c'), {
    t: 'or',
    l: { t: 'ident', name: 'a' },
    r: { t: 'and', l: { t: 'ident', name: 'b' }, r: { t: 'ident', name: 'c' } },
  });
  // not 可叠套且优先级最高
  assert.deepEqual(parseOf('not not a'), {
    t: 'not',
    e: { t: 'not', e: { t: 'ident', name: 'a' } },
  });
  // 括号改变结合
  assert.deepEqual(parseOf('(a or b) and c'), {
    t: 'and',
    l: { t: 'or', l: { t: 'ident', name: 'a' }, r: { t: 'ident', name: 'b' } },
    r: { t: 'ident', name: 'c' },
  });
});

test('parse：语法错误 fail-closed（多余 token / 意外结束 / 缺右括号 / 非法操作数）', () => {
  assert.throws(() => parseOf('a b'), /多余 token/);
  assert.throws(() => parseOf('a == '), /表达式意外结束/);
  assert.throws(() => parseOf('not'), /表达式意外结束/);
  assert.throws(() => parseOf('(a'), /缺少右括号/);
  assert.throws(() => parseOf('a == )'), /表达式语法错误/);
  assert.throws(() => parseOf('a and and b'), /表达式语法错误/);
  assert.throws(() => parseOf('a or or b'), /表达式语法错误/);
  assert.throws(() => parseOf('not not'), /表达式意外结束/);
  assert.throws(() => parseOf('in b'), /表达式语法错误/);
  assert.throws(() => parseOf('~ b'), /表达式语法错误/);
});
