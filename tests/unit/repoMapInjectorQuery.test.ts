/**
 * repo-map 查询派生行为等价判据（M60 重构）：`RepoMapInjector.deriveQueryText` 委托
 * `TaskQueryDeriver` 后，旧口径（≤3 条真实 user 消息、排除 synthetic、正序拼接）逐样本对拍不变。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { RepoMapInjector } from '../../src/kernel/context/repoMapInjector.ts';
import { TaskQueryDeriver } from '../../src/kernel/context/taskQueryDeriver.ts';

/** 事件构造器（payload 形状与投影侧一致）。 */
const userEvent = (content: string, synthetic = false): SessionEvent =>
  ({
    id: `e-${content.slice(0, 4)}`,
    ts: '2026-11-14T00:00:00.000Z',
    type: 'user',
    payload: { content, ...(synthetic ? { synthetic: true } : {}) },
  }) as unknown as SessionEvent;

test('m60-retrieval-context: 委托后旧口径不变——最多 3 条、synthetic 排除、正序拼接', () => {
  const events = [
    userEvent('任务甲'),
    userEvent('任务乙'),
    { type: 'assistant', payload: { content: '机器话' } } as unknown as SessionEvent,
    userEvent('被注入的 nudge', true),
    userEvent('任务丙'),
    userEvent('任务丁'),
  ];
  // 倒序取最近 3 条真实 user（丁/丙/乙，synthetic 与机器话跳过）⇒ 正序拼接。
  const expected = '任务乙\n任务丙\n任务丁';
  assert.equal(RepoMapInjector.deriveQueryText(events), expected);
  assert.equal(TaskQueryDeriver.derive(events), expected);
});

test('m60-retrieval-context: 边界一致——空日志 / 全 synthetic / 空白内容', () => {
  assert.equal(RepoMapInjector.deriveQueryText([]), '');
  assert.equal(RepoMapInjector.deriveQueryText([userEvent('nudge', true)]), '');
  assert.equal(RepoMapInjector.deriveQueryText([userEvent('   ')]), '');
  assert.equal(RepoMapInjector.deriveQueryText([userEvent('  有内容  ')]), '有内容');
});
