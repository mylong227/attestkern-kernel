/**
 * 阶段4-d-7 端口迁移新增分支判据：
 *  - ToolIntentPolicy.modeOf 四态解析（含未知值 fail-closed 到 shadow）；
 *  - ToolIntentClassifier 派生/编排工具分支（从 ToolIntentPolicy 拆出后的单一真源）；
 *  - 既有 ToolIntentPolicy.classify 薄委托与 classifier 逐位等价（零行为变更）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import { ToolIntentClassifier } from '../../src/kernel/util/toolIntentClassifier.ts';
import { ToolIntentPolicy } from '../../src/kernel/util/toolIntentPolicy.ts';
import { ToolIntentPolicy as LegacyToolIntentPolicy } from '../../src/kernel/security/toolIntentPolicy.ts';

const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: 'c-4d7',
  name,
  arguments: args,
});

test('modeOf：off/shadow/enforce 原样解析，undefined 与未知值 fail-closed 到 shadow', () => {
  assert.equal(ToolIntentPolicy.modeOf('off'), 'off');
  assert.equal(ToolIntentPolicy.modeOf('shadow'), 'shadow');
  assert.equal(ToolIntentPolicy.modeOf('enforce'), 'enforce');
  assert.equal(ToolIntentPolicy.modeOf(undefined), 'shadow');
  assert.equal(ToolIntentPolicy.modeOf('bogus'), 'shadow');
  assert.equal(ToolIntentPolicy.modeOf(''), 'shadow');
});

test('classifier：派生/编排工具落 write/high 并留证（4-d-7 拆类分支）', () => {
  for (const name of ['subagent', 'delegate', 'run_goal', 'run_workflow', 'run_plan']) {
    const intent = ToolIntentClassifier.classify(callOf(name));
    assert.equal(intent.kind, 'write', name);
    assert.equal(intent.risk, 'high', name);
    assert.ok(intent.reasons.some((reason) => reason.includes('可派生')), name);
  }
});

test('classifier：读/写/删除/执行/网络/外部/记忆/状态/未知各支逐位判定', () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ['read_file', 'read', 'low'],
    ['write_file', 'write', 'medium'],
    ['rollback', 'delete', 'high'],
    ['shell', 'exec', 'medium'],
    ['web_fetch', 'network', 'medium'],
    ['mcp__srv__tool', 'external_tool', 'medium'],
    ['memory_search', 'read', 'low'],
    ['remember', 'memory', 'medium'],
    ['todo_read', 'read', 'low'],
    ['plan_write', 'state', 'medium'],
    ['unknown_tool', 'unknown', 'low'],
  ];
  for (const [name, kind, risk] of cases) {
    const intent = ToolIntentClassifier.classify(callOf(name));
    assert.equal(intent.kind, kind, name);
    assert.equal(intent.risk, risk, name);
  }
});

test('classifier：破坏性命令升 high 并留证；普通命令维持 medium', () => {
  const destructive = ToolIntentClassifier.classify(callOf('shell', { command: 'rm -rf /' }));
  assert.equal(destructive.risk, 'high');
  assert.ok(destructive.reasons.some((reason) => reason.includes('破坏性')));
  const safe = ToolIntentClassifier.classify(callOf('shell', { command: 'echo hi' }));
  assert.equal(safe.risk, 'medium');
});

test('薄委托：Legacy ToolIntentPolicy.classify 与 classifier 逐位等价', () => {
  for (const name of ['read_file', 'write_file', 'subagent', 'rollback', 'shell', 'web_fetch', 'mcp__x', 'remember', 'plan_write', 'weird']) {
    const call = callOf(name, { command: 'echo hi' });
    assert.deepEqual(LegacyToolIntentPolicy.classify(call), ToolIntentClassifier.classify(call), name);
  }
});
