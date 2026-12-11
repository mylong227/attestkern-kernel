/**
 * 覆盖补测：`adapters/tool/meta/policyEvalTool.ts`（策略求值工具）。
 *
 * PolicyPort 用桩断言「规则/事实/默认效应」的透传与归一；另用真实 `SafePolicyEvaluator`
 * 验证端到端决策（allow / deny / ask + 命中规则 + warnings）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PolicyEvalTool } from '../../../../src/kernel/adapters/tool/meta/policyEvalTool.ts';
import { SafePolicyEvaluator } from '../../../../src/kernel/adapters/policy/safePolicyEvaluator.ts';
import type { PolicyEffect } from '../../../../src/contracts/ports/runtime/policy/policyEffect.ts';
import type { PolicyFacts } from '../../../../src/contracts/ports/runtime/policy/policyFacts.ts';
import type { PolicyPort } from '../../../../src/contracts/ports/runtime/policy/policyPort.ts';
import type { PolicyRule } from '../../../../src/contracts/ports/runtime/policy/policyRule.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

class RecordingPolicy implements PolicyPort {
  public readonly evaluations: {
    readonly rules: readonly PolicyRule[];
    readonly facts: PolicyFacts;
    readonly defaultEffect: PolicyEffect | undefined;
  }[] = [];

  public evaluate(
    rules: readonly PolicyRule[],
    facts: PolicyFacts,
    defaultEffect?: PolicyEffect,
  ): { effect: PolicyEffect; matchedRule: string | null; warnings: readonly string[] } {
    this.evaluations.push({ rules, facts, defaultEffect });
    return { effect: 'allow', matchedRule: 'r1', warnings: ['w1'] };
  }

  public test(): boolean {
    return true;
  }
}

const context: ToolContext = { sessionId: 'sess-policy', workspaceRoot: process.cwd() };
const call = (args: Record<string, unknown>): ToolCall => ({ id: 'call-policy', name: 'policy_eval', arguments: args });

test('工具定义：rules / facts 必填，default_effect 可选', () => {
  const tool = new PolicyEvalTool();
  assert.equal(tool.definition.name, 'policy_eval');
  assert.deepEqual(tool.definition.parameters.required, ['rules', 'facts']);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['rules', 'facts', 'default_effect']);
});

test('rules 非数组 / facts 非对象 ⇒ 失败且不调用求值器', async () => {
  const policy = new RecordingPolicy();
  const tool = new PolicyEvalTool(policy);
  for (const [rules, facts] of [
    [undefined, {}],
    [{}, {}],
    [[], null],
    [[], 'facts'],
    [[], undefined],
  ] as const) {
    const result = await tool.handle(call({ rules, facts }), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'rules 须为数组、facts 须为对象');
  }
  assert.equal(policy.evaluations.length, 0);
});

test('规则字段归一：name 缺省 rule-<idx>、when 缺省空串、effect 缺省 ask', async () => {
  const policy = new RecordingPolicy();
  const tool = new PolicyEvalTool(policy);
  await tool.handle(
    call({
      rules: [{}, { name: 'named' }, { name: 'n2', when: 'x == 1', effect: 'deny' }],
      facts: { x: 1 },
    }),
    context,
  );
  assert.deepEqual(policy.evaluations[0]?.rules, [
    { name: 'rule-0', when: '', effect: 'ask' },
    { name: 'named', when: '', effect: 'ask' },
    { name: 'n2', when: 'x == 1', effect: 'deny' },
  ]);
  assert.deepEqual(policy.evaluations[0]?.facts, { x: 1 });
  assert.equal(policy.evaluations[0]?.defaultEffect, 'ask');
});

test('default_effect 透传（字符串原样交给求值器）', async () => {
  const policy = new RecordingPolicy();
  const tool = new PolicyEvalTool(policy);
  await tool.handle(
    call({ rules: [], facts: {}, default_effect: 'deny' }),
    context,
  );
  assert.equal(policy.evaluations[0]?.defaultEffect, 'deny');
});

test('成功 ⇒ JSON 输出 effect / matched_rule / warnings', async () => {
  const tool = new PolicyEvalTool(new RecordingPolicy());
  const result = await tool.handle(call({ rules: [], facts: {} }), context);
  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(String(result.output)), {
    effect: 'allow',
    matched_rule: 'r1',
    warnings: ['w1'],
  });
});

test('求值器抛错 ⇒ ok:false 且带前缀；非 Error 抛出值按消息归一', async () => {
  const throwing: PolicyPort = {
    evaluate: () => {
      throw new Error('bad expression');
    },
    test: () => false,
  };
  const result = await new PolicyEvalTool(throwing).handle(call({ rules: [], facts: {} }), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /^policy_eval 失败: bad expression$/);

  const throwingString: PolicyPort = {
    evaluate: () => {
      throw new Error('plain');
    },
    test: () => false,
  };
  const second = await new PolicyEvalTool(throwingString).handle(call({ rules: [], facts: {} }), context);
  assert.match(String(second.error), /^policy_eval 失败: plain$/);
});

test('真实求值器：首条命中 deny ⇒ effect/matched_rule 如实回传', async () => {
  const tool = new PolicyEvalTool(new SafePolicyEvaluator());
  const result = await tool.handle(
    call({
      rules: [
        { name: 'allow-read', when: 'tool == "read"', effect: 'allow' },
        { name: 'deny-rm', when: 'tool == "rm"', effect: 'deny' },
      ],
      facts: { tool: 'rm' },
      default_effect: 'ask',
    }),
    context,
  );
  assert.equal(result.ok, true);
  const output = JSON.parse(String(result.output)) as Record<string, unknown>;
  assert.equal(output['effect'], 'deny');
  assert.equal(output['matched_rule'], 'deny-rm');
});

test('真实求值器：无规则命中 ⇒ 使用 default_effect（默认 ask）', async () => {
  const tool = new PolicyEvalTool(new SafePolicyEvaluator());
  const withDefault = await tool.handle(
    call({ rules: [{ name: 'n', when: 'x == 1', effect: 'allow' }], facts: { x: 2 }, default_effect: 'deny' }),
    context,
  );
  assert.equal((JSON.parse(String(withDefault.output)) as { effect: string }).effect, 'deny');

  const implicit = await tool.handle(
    call({ rules: [{ name: 'n', when: 'x == 1', effect: 'allow' }], facts: { x: 2 } }),
    context,
  );
  assert.equal((JSON.parse(String(implicit.output)) as { effect: string }).effect, 'ask');
});

test('真实求值器：规则表达式非法 ⇒ fail-closed 跳过并产出 warnings', async () => {
  const tool = new PolicyEvalTool(new SafePolicyEvaluator());
  const result = await tool.handle(
    call({
      rules: [
        { name: 'broken', when: 'x ==== 1', effect: 'allow' },
        { name: 'fallback', when: '', effect: 'deny' },
      ],
      facts: { x: 1 },
    }),
    context,
  );
  const output = JSON.parse(String(result.output)) as { effect: string; warnings: readonly string[] };
  assert.equal(output.effect, 'deny');
  assert.equal(output.warnings.length, 1);
  assert.match(output.warnings[0] ?? '', /broken/);
});
