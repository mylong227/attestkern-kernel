/**
 * 覆盖补测：`src/kernel/context/compaction/compactionStateAudit.ts`。
 *
 * 既有用例只钉了「结构段标记与重建器同源」；本文件补状态提取（已改文件 / 验证命令 /
 * 未完成待办）与缺失上报的**全部数据形状**：非数组 / 非对象项 / 状态过滤 / 空内容 /
 * 超 80 字符单行化 / 上报上限截断，以及 ok 与 warn 两条留痕分支。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import { CompactionStateAudit } from '../../../../src/kernel/context/compaction/compactionStateAudit.ts';
import { HarnessTexts } from '../../../../src/kernel/core/harnessTexts/harnessTexts.ts';

/** 目标段标记（与重建器同一文案源）。 */
const goalLabel = (): string =>
  HarnessTexts.compaction('goalSection', { goal: '' }).split('\n')[0] ?? '';

/** 历史段标记（与重建器同一文案源）。 */
const historyLabel = (): string =>
  HarnessTexts.compaction('historySection', { history: '' }).split('\n')[0] ?? '';

/** 构造一条带工具调用的 assistant 消息。 */
const assistantWithCalls = (
  calls: readonly { readonly name: string; readonly arguments: Record<string, unknown> }[],
): ModelMessage => ({
  role: 'assistant',
  content: '',
  toolCalls: calls.map((call, index) => ({ id: `call-${String(index)}`, name: call.name, arguments: call.arguments })),
});

test('audit：四类状态全部在场 ⇒ ok=true 且 checked 计数如实', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '把 src/a.ts 的导出改成默认导出' },
    assistantWithCalls([
      { name: 'write_file', arguments: { path: 'src/a.ts' } },
      { name: 'shell', arguments: { command: 'npm run typecheck' } },
      {
        name: 'todo_write',
        arguments: {
          todos: [
            { content: '补测试', status: 'pending' },
            { content: '已完成的项', status: 'completed' },
            { content: '在做的项', status: 'in_progress' },
          ],
        },
      },
    ]),
  ];
  const summary = [
    goalLabel(),
    '- 把 src/a.ts 的导出改成默认导出',
    historyLabel(),
    '- 改了 SRC/A.TS 并跑了 npm run typecheck',
    '下一步：补测试 / 在做的项',
  ].join('\n');
  const result = CompactionStateAudit.audit(summary, head);
  assert.equal(result.ok, true, JSON.stringify(result.missing));
  assert.deepEqual(result.checked, { editedFiles: 1, commands: 1, openTodos: 2 });
  assert.deepEqual(result.missing, []);
});

test('audit：文件 / 命令 / 待办全部缺失 ⇒ 逐项上报（含归一化大小写与反斜杠）', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '目标' },
    assistantWithCalls([
      { name: 'edit', arguments: { path: 'src\\b.ts' } },
      { name: 'shell', arguments: { command: 'npm test' } },
      { name: 'todo_write', arguments: { todos: [{ content: '待办甲', status: 'pending' }] } },
    ]),
  ];
  const summary = `${goalLabel()}\n${historyLabel()}\n`;
  const result = CompactionStateAudit.audit(summary, head);
  assert.equal(result.ok, false);
  assert.ok(result.missing.some((entry) => entry.includes('已改文件未进摘要')));
  assert.ok(result.missing.some((entry) => entry.includes('验证命令未进摘要')));
  assert.ok(result.missing.some((entry) => entry.includes('未完成待办未进摘要')));
  assert.equal(result.checked.editedFiles, 1);
});

test('audit：缺结构段时把缺失段名并成一条上报', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '目标' },
    { role: 'assistant', content: '做了点事' },
  ];
  const result = CompactionStateAudit.audit('只有一句话的摘要', head);
  assert.ok(result.missing.some((entry) => entry.includes('摘要缺结构段')));
});

test('audit：无用户 / 无助手消息 ⇒ 不要求任何结构段', () => {
  const result = CompactionStateAudit.audit('纯摘要', [{ role: 'system', content: 'sys' }]);
  assert.equal(result.ok, true);
  assert.equal(result.missing.length, 0);
});

test('audit：缺失项超过上报上限时只留 8 条（不刷屏）', () => {
  const calls = Array.from({ length: 12 }, (_unused, index) => ({
    name: 'write_file',
    arguments: { path: `src/file${String(index)}.ts` },
  }));
  const head: ModelMessage[] = [
    { role: 'user', content: '目标' },
    assistantWithCalls(calls),
  ];
  const result = CompactionStateAudit.audit('无关摘要', head);
  assert.equal(result.missing.length, 8);
  assert.equal(result.checked.editedFiles, 12);
});

test('extractState：非 assistant / 无 toolCalls / 非法参数形状一律跳过', () => {
  const head: ModelMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '无调用' },
    assistantWithCalls([
      { name: 'write_file', arguments: { path: 42 } },
      { name: 'edit', arguments: { path: '   ' } },
      { name: 'shell', arguments: { command: 7 } },
      { name: 'shell', arguments: { command: '' } },
      // 非数组 todos ⇒ 未完成清单清空
      { name: 'todo_write', arguments: { todos: 'nope' } },
    ]),
  ];
  const state = CompactionStateAudit.extractState(head);
  assert.deepEqual(state.editedFiles, []);
  assert.deepEqual(state.commands, []);
  assert.deepEqual(state.openTodos, []);
});

test('extractState：todo_write last-write-wins，且过滤非对象 / 未知状态 / 空内容', () => {
  const head: ModelMessage[] = [
    assistantWithCalls([
      { name: 'todo_write', arguments: { todos: [{ content: '第一次', status: 'pending' }] } },
      {
        name: 'todo_write',
        arguments: {
          todos: [
            null,
            'string-item',
            { content: '被完成', status: 'completed' },
            { content: '未知状态', status: 'weird' },
            { content: 99, status: 'pending' },
            { content: '   ', status: 'in_progress' },
            { content: '保留这一条', status: 'pending' },
          ],
        },
      },
    ]),
  ];
  const state = CompactionStateAudit.extractState(head);
  assert.deepEqual(state.openTodos, ['保留这一条']);
});

test('extractState：去重（同路径 / 同命令只留一次）并压成单行', () => {
  const head: ModelMessage[] = [
    assistantWithCalls([
      { name: 'write_file', arguments: { path: 'src/a.ts' } },
      { name: 'write_file', arguments: { path: 'src/a.ts' } },
      { name: 'shell', arguments: { command: 'npm   run\n test' } },
      { name: 'shell', arguments: { command: 'npm run test' } },
    ]),
  ];
  const state = CompactionStateAudit.extractState(head);
  assert.deepEqual(state.editedFiles, ['src/a.ts']);
  assert.deepEqual(state.commands, ['npm run test']);
});

test('extractState：超 80 字符的命令与待办被截断并以省略号收尾', () => {
  const longCommand = `npm run ${'x'.repeat(120)}`;
  const longTodo = `处理 ${'y'.repeat(120)}`;
  const head: ModelMessage[] = [
    assistantWithCalls([
      { name: 'shell', arguments: { command: longCommand } },
      { name: 'todo_write', arguments: { todos: [{ content: longTodo, status: 'pending' }] } },
    ]),
  ];
  const state = CompactionStateAudit.extractState(head);
  assert.equal(state.commands[0]?.length, 81);
  assert.ok(state.commands[0]?.endsWith('…'));
  assert.equal(state.openTodos[0]?.length, 81);
  assert.ok(state.openTodos[0]?.endsWith('…'));
});

test('auditAndLog：ok 与缺失两条留痕分支都不改返回结论', () => {
  const head: ModelMessage[] = [
    { role: 'user', content: '目标' },
    assistantWithCalls([{ name: 'write_file', arguments: { path: 'src/a.ts' } }]),
  ];
  const ok = CompactionStateAudit.auditAndLog(`${goalLabel()}\n${historyLabel()}\nsrc/a.ts`, head);
  assert.equal(ok.ok, true);
  const missing = CompactionStateAudit.auditAndLog('空洞摘要', head);
  assert.equal(missing.ok, false);
  assert.ok(missing.missing.length > 0);
});
