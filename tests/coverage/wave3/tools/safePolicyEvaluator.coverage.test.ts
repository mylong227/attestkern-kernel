/**
 * 覆盖补测：`adapters/policy/safePolicyEvaluator.ts`（策略表达式求值层）。
 *
 * 语法层已在 `wave2/assembly-memory/safePolicyParser.coverage.test.ts` 覆盖；本文件只补
 * 求值层：规则集按序匹配 / 解析失败 fail-closed 跳过 / 默认效应、比较与 `in`/`~` 的
 * 全部操作数形态、子表达式保守求值、未知运算符的兜底 false。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SafePolicyEvaluator } from '../../../../src/kernel/adapters/policy/safePolicyEvaluator.ts';
import type { Ast } from '../../../../src/kernel/adapters/policy/safePolicyEvaluator/ast.ts';
import type { PolicyRule } from '../../../../src/contracts/ports/runtime/policy/policyRule.ts';

const evaluator = new SafePolicyEvaluator();

const rule = (name: string, when: string, effect: PolicyRule['effect']): PolicyRule => ({
  name,
  when,
  effect,
});

test('evaluate：首条命中即生效；空 when 恒真（兜底规则）', () => {
  const decision = evaluator.evaluate(
    [rule('first', 'flag == true', 'allow'), rule('fallback', '', 'ask')],
    { flag: true },
  );
  assert.deepEqual(decision, { effect: 'allow', matchedRule: 'first', warnings: [] });

  const fallback = evaluator.evaluate([rule('fallback', '   ', 'deny')], {});
  assert.deepEqual(fallback, { effect: 'deny', matchedRule: 'fallback', warnings: [] });
});

test('evaluate：无命中回落默认 ask / 显式默认效应', () => {
  const defaulted = evaluator.evaluate([rule('never', 'missing == 1', 'allow')], {});
  assert.deepEqual(defaulted, { effect: 'ask', matchedRule: null, warnings: [] });
  const explicit = evaluator.evaluate([], {}, 'deny');
  assert.deepEqual(explicit, { effect: 'deny', matchedRule: null, warnings: [] });
});

test('evaluate：解析失败的规则 fail-closed 跳过并记 warnings，后续规则照常求值', () => {
  const decision = evaluator.evaluate(
    [
      rule('broken', 'a == ', 'allow'),
      rule('good', 'a == 1', 'deny'),
    ],
    { a: 1 },
  );
  assert.equal(decision.effect, 'deny');
  assert.equal(decision.matchedRule, 'good');
  assert.equal(decision.warnings.length, 1);
  assert.match(decision.warnings[0] ?? '', /规则「broken」表达式解析失败已跳过/);
});

test('test：成功表达式返回真值；任何解析/求值异常归一为 false（fail-closed）', () => {
  assert.equal(evaluator.test('flag', { flag: true }), true);
  assert.equal(evaluator.test('flag', { flag: false }), false);
  assert.equal(evaluator.test('a == 1 and not b', { a: 1, b: false }), true);
  assert.equal(evaluator.test('a == ', { a: 1 }), false);
  assert.equal(evaluator.test('a ~ "["', { a: 'x' }), false);
});

test('evalAst：val / ident / not / and / or 的短路与缺失标识符', () => {
  assert.equal(SafePolicyEvaluator.evalAst({ t: 'val', v: true }, {}), true);
  assert.equal(SafePolicyEvaluator.evalAst({ t: 'val', v: false }, {}), false);
  assert.equal(SafePolicyEvaluator.evalAst({ t: 'val', v: 0 }, {}), false);
  assert.equal(SafePolicyEvaluator.evalAst({ t: 'ident', name: 'x' }, { x: true }), true);
  assert.equal(SafePolicyEvaluator.evalAst({ t: 'ident', name: 'x' }, {}), false);
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'not', e: { t: 'ident', name: 'x' } },
      { x: false },
    ),
    true,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'and', l: { t: 'ident', name: 'a' }, r: { t: 'ident', name: 'b' } },
      { a: true, b: false },
    ),
    false,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'or', l: { t: 'ident', name: 'a' }, r: { t: 'ident', name: 'b' } },
      { a: false, b: true },
    ),
    true,
  );
});

test('evalAst / looseEq：== 与 != 按「数字/布尔严格、其余转字符串」比较', () => {
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '==', l: { t: 'val', v: 1 }, r: { t: 'val', v: 1 } },
      {},
    ),
    true,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '==', l: { t: 'val', v: true }, r: { t: 'val', v: true } },
      {},
    ),
    true,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '==', l: { t: 'val', v: 1 }, r: { t: 'val', v: '1' } },
      {},
    ),
    true,
    '跨类型按字符串比较（宽松相等）',
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '!=', l: { t: 'val', v: 'a' }, r: { t: 'val', v: 'b' } },
      {},
    ),
    true,
  );
  assert.equal(SafePolicyEvaluator.looseEq(1, 1), true);
  assert.equal(SafePolicyEvaluator.looseEq(1, 2), false);
  assert.equal(SafePolicyEvaluator.looseEq(true, true), true);
  assert.equal(SafePolicyEvaluator.looseEq(true, false), false);
  assert.equal(SafePolicyEvaluator.looseEq('1', 1), true);
  assert.equal(SafePolicyEvaluator.looseEq(undefined, ''), false);
});

test('evalAst：~ 正则（含非法正则 / 非字符串操作数一律 false）', () => {
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '~', l: { t: 'val', v: 'abc-123' }, r: { t: 'val', v: '\\d+' } },
      {},
    ),
    true,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '~', l: { t: 'val', v: 'abc' }, r: { t: 'val', v: '^z' } },
      {},
    ),
    false,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '~', l: { t: 'val', v: 1 }, r: { t: 'val', v: '1' } },
      {},
    ),
    false,
    '非字符串左侧 ⇒ false',
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '~', l: { t: 'val', v: 'x' }, r: { t: 'val', v: 1 } },
      {},
    ),
    false,
    '非字符串右侧 ⇒ false',
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      { t: 'cmp', op: '~', l: { t: 'val', v: 'x' }, r: { t: 'val', v: '[' } },
      {},
    ),
    false,
    '非法正则 ⇒ false',
  );
});

test('evalAst：in 支持数组包含 / 字符串子串 / 其它右侧类型返回 false', () => {
  const facts = { mode: 'safe', modes: ['safe', 'locked'], pattern: 'unsafe-mode' };
  assert.equal(
    SafePolicyEvaluator.evalAst(
      {
        t: 'cmp',
        op: 'in',
        l: { t: 'ident', name: 'mode' },
        r: { t: 'ident', name: 'modes' },
      },
      facts,
    ),
    true,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      {
        t: 'cmp',
        op: 'in',
        l: { t: 'ident', name: 'mode' },
        r: { t: 'val', v: 'other' },
      },
      facts,
    ),
    false,
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      {
        t: 'cmp',
        op: 'in',
        l: { t: 'ident', name: 'mode' },
        r: { t: 'ident', name: 'pattern' },
      },
      facts,
    ),
    true,
    '字符串右侧按子串判定',
  );
  assert.equal(
    SafePolicyEvaluator.evalAst(
      {
        t: 'cmp',
        op: 'in',
        l: { t: 'ident', name: 'mode' },
        r: { t: 'val', v: 3 },
      },
      facts,
    ),
    false,
    '其它右侧类型 ⇒ false',
  );
});

test('evalAst：未知运算符走兜底 false（不抛错）', () => {
  const unknown = {
    t: 'cmp',
    op: '?',
    l: { t: 'val', v: 1 },
    r: { t: 'val', v: 1 },
  } as unknown as Ast;
  assert.equal(SafePolicyEvaluator.evalAst(unknown, {}), false);
});

test('resolve：字面量原样 / 标识符缺失为空串 / 子表达式保守求值为布尔', () => {
  assert.equal(SafePolicyEvaluator.resolve({ t: 'val', v: 'x' }, {}), 'x');
  assert.equal(SafePolicyEvaluator.resolve({ t: 'ident', name: 'missing' }, {}), '');
  assert.deepEqual(
    SafePolicyEvaluator.resolve({ t: 'ident', name: 'list' }, { list: ['a', 'b'] }),
    ['a', 'b'],
  );
  assert.equal(
    SafePolicyEvaluator.resolve(
      { t: 'cmp', op: '==', l: { t: 'val', v: 1 }, r: { t: 'val', v: 1 } },
      {},
    ),
    true,
  );
});

test('compileExpression：语法错误抛错（由调用方决定 fail-closed 跳过）', () => {
  assert.deepEqual(SafePolicyEvaluator.compileExpression('a == 1'), {
    t: 'cmp',
    op: '==',
    l: { t: 'ident', name: 'a' },
    r: { t: 'val', v: 1 },
  });
  assert.throws(() => SafePolicyEvaluator.compileExpression('a =='), /表达式意外结束/);
});
test('CR5：`~` 拒绝灾难性回溯正则（policy_eval 规则来自模型）', () => {
  const evaluator = new SafePolicyEvaluator();
  const decision = evaluator.evaluate(
    [rule('redos', "x ~ '(a+)+$'", 'deny')],
    { x: `${'a'.repeat(40)}!` },
  );
  assert.notEqual(decision.effect, 'deny', '危险正则不得执行，按 false 处理');
  assert.equal(decision.matchedRule, null);

  // 常规正则仍正常工作。
  const normal = evaluator.evaluate([rule('ok', "x ~ '^a+$'", 'allow')], { x: 'aaa' });
  assert.deepEqual(normal, { effect: 'allow', matchedRule: 'ok', warnings: [] });
});
