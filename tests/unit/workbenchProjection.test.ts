/**
 * 单元测试：工作台枢纽与状态投影（m6-workbench-bridge 的内核面）。
 *
 * 锁三条性质：
 *  - `SessionProjector.project` 纯函数确定性：同输入两次投影逐字节相同；
 *  - 投影口径：工具结果按 callId 配对工具名、reasoning 挂 assistant、压缩游标剔除、
 *    rollback 墓碑成 notice、todo/plan/turn_diff/usage 聚合；
 *  - `WorkbenchHub` 双端口语义：emit 扇出 + 缓冲 + 注册表；ask 挂起 → answer resolve，
 *    新提问覆盖旧 pending（空回答放行，不静默吞）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { SessionProjector } from '../../src/kernel/workbench/projectSession/sessionProjector.ts';
import { WorkbenchHub } from '../../src/kernel/workbench/workbenchHub.ts';
import type { SessionEvent } from '../../src/index.ts';

/** 构造测试事件（id/seq/timestamp 确定性）。 */
const ev = (
  type: SessionEvent['type'],
  payload: Record<string, unknown>,
  seq: number,
  sessionId = 's1',
): SessionEvent => ({
  id: `id-${String(seq)}`,
  type,
  sessionId,
  timestamp: `2026-11-04T00:00:${String(seq).padStart(2, '0')}Z`,
  seq,
  payload,
});

describe('SessionProjector.project', () => {
  test('确定性：同输入两次投影逐字节相同', () => {
    const events = [
      ev('user', { content: '把配置改成 YAML' }, 1),
      ev('reasoning', { content: '先读现有文件' }, 2),
      ev('assistant', { content: '开始读取。' }, 3),
      ev('tool_call', { callId: 'c1', name: 'read_file', args: { path: 'a.ts' } }, 4),
      ev('tool_result', { callId: 'c1', ok: true, output: '文件内容' }, 5),
    ];
    assert.equal(
      JSON.stringify(SessionProjector.project(events)),
      JSON.stringify(SessionProjector.project(events)),
    );
  });

  test('口径：reasoning 挂 assistant；tool_result 按 callId 配对工具名与 ok；文件取名字', () => {
    const state = SessionProjector.project([
      ev('reasoning', { content: '想想' }, 1),
      ev('assistant', { content: '动手' }, 2),
      ev('tool_call', { callId: 'c9', name: 'write_file' }, 3),
      ev('tool_result', { callId: 'c9', ok: false, error: '磁盘满', files: [{ name: 'a.patch' }] }, 4),
    ]);
    const [assistant, tool] = state.messages;
    assert.equal(assistant?.reasoning, '想想');
    assert.equal(tool?.kind, 'tool');
    assert.equal(tool?.toolName, 'write_file');
    assert.equal(tool?.ok, false);
    assert.equal(tool?.text, '磁盘满');
    assert.deepEqual(tool?.files, ['a.patch']);
  });

  test('口径：压缩游标剔除；todo/plan/turn_diff/usage 聚合；rollback 成 notice', () => {
    const state = SessionProjector.project([
      ev('system', { content: 'ATTESTKERN_COMPACTION_V1 upTo=3 hash=abc' }, 1),
      ev('system', { content: '环境说明' }, 2),
      ev('system', { content: 'ATTESTKERN_RETRIEVAL_V1 {"mode":"bm25","injected":[]}' }, 3),
      ev('todo', { todos: [{ content: 'x', status: 'pending' }] }, 4),
      ev('plan', { steps: ['a'] }, 5),
      ev('turn_diff', { diff: '--- a\n+++ b' }, 6),
      ev('model', { usage: { totalTokens: 10 } }, 7),
      ev('rollback', { ok: true, note: '已回滚到检查点 cp1' }, 8),
    ]);
    assert.equal(state.messages.filter((m) => m.role === 'system').length, 1, '压缩游标与检索供给审计（review-r5 P1）不得进人面');
    assert.deepEqual(state.todos, [{ content: 'x', status: 'pending' }]);
    assert.deepEqual(state.plan, { steps: ['a'] });
    assert.deepEqual(state.turnDiffs, ['--- a\n+++ b']);
    assert.equal(state.usage.length, 1);
    const notice = state.messages.find((m) => m.kind === 'notice');
    assert.equal(notice?.text, '已回滚到检查点 cp1');
  });

  test('合并：mergeEvents 按 id 去重，history 在前 live 补后', () => {
    const history = [ev('user', { content: 'a' }, 1)];
    const live = [history[0]!, ev('assistant', { content: 'b' }, 2)];
    const merged = SessionProjector.mergeEvents(history, live);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]?.type, 'user');
    assert.equal(merged[1]?.type, 'assistant');
  });
});

describe('WorkbenchHub', () => {
  test('emit：扇出到该会话订阅者 + 注册表计数 + 缓冲可取', () => {
    const hub = new WorkbenchHub();
    const seen: string[] = [];
    const other: string[] = [];
    hub.subscribe('s1', (e) => seen.push(e.type));
    hub.subscribe('s2', (e) => other.push(e.type));
    hub.emit(ev('user', { content: 'hi' }, 1));
    hub.emit(ev('assistant', { content: 'yo' }, 2));
    hub.emit(ev('user', { content: 'other' }, 3, 's2'));
    assert.deepEqual(seen, ['user', 'assistant']);
    assert.deepEqual(other, ['user']);
    assert.equal(hub.eventsOf('s1').length, 2);
    const info = hub.sessionInfos().find((s) => s.sessionId === 's1');
    assert.equal(info?.eventCount, 2);
    assert.equal(info?.lastSeq, 2);
  });

  test('提问桥：ask 挂起 → state 可见 → answer resolve 且答案原样返回', async () => {
    const hub = new WorkbenchHub({ now: () => '2026-11-04T00:00:00Z' });
    const pending = hub
      .ask([{ id: 'q1', question: '继续吗？', options: [{ label: '是' }, { label: '否' }] }], { sessionId: 's1' })
      .then((answers) => answers);
    const live = hub.pendingAsk('s1');
    assert.equal(live?.questions[0]?.id, 'q1');
    assert.equal(live?.askedAt, '2026-11-04T00:00:00Z');
    assert.equal(hub.answer('s1', [{ id: 'q1', selected: ['是'] }]), true);
    assert.deepEqual(await pending, [{ id: 'q1', selected: ['是'] }]);
    assert.equal(hub.pendingAsk('s1'), undefined, '回答后 pending 清空');
    assert.equal(hub.answer('s1', []), false, '无 pending 时返回 false（调用方回 409）');
  });

  test('覆盖语义：同会话新提问把旧 pending 以空回答放行（不静默吞）', async () => {
    const hub = new WorkbenchHub();
    const first = hub.ask([{ id: 'a', question: '第一个' }], { sessionId: 's' });
    const second = hub.ask([{ id: 'b', question: '第二个' }], { sessionId: 's' });
    assert.deepEqual(await first, [], '被覆盖的旧提问放行空回答');
    assert.equal(hub.pendingAsk('s')?.questions[0]?.id, 'b');
    hub.answer('s', [{ id: 'b', selected: [] }]);
    assert.deepEqual(await second, [{ id: 'b', selected: [] }]);
  });
});

describe('SessionProjector.project（进行中工具）', () => {
  test('pending：已发起未回结果的工具调用呈现为「运行中」，结果到达后消失', () => {
    const base = [
      ev('user', { content: '跑长任务' }, 1),
      ev('tool_call', { callId: 'p1', name: 'shell', args: { command: 'sleep 30' } }, 2),
    ];
    const running = SessionProjector.project(base);
    const pending = running.messages.find((m) => m.kind === 'tool');
    assert.equal(pending?.pending, true, '无结果的调用必须呈现 pending');
    assert.equal(pending?.toolName, 'shell');
    assert.equal(pending?.ok, undefined);

    const done = SessionProjector.project([...base, ev('tool_result', { callId: 'p1', ok: true, output: '完成' }, 3)]);
    const finished = done.messages.find((m) => m.kind === 'tool');
    assert.equal(finished?.pending, undefined, '结果到达后 pending 消失');
    assert.equal(finished?.ok, true);
  });

  test('pending 仍确定性：同输入两次投影一致（含 pending 尾巴）', () => {
    const events = [
      ev('user', { content: 'x' }, 1),
      ev('tool_call', { callId: 'a', name: 'grep' }, 2),
      ev('tool_result', { callId: 'a', ok: true }, 3),
      ev('tool_call', { callId: 'b', name: 'read_file' }, 4),
    ];
    assert.equal(
      JSON.stringify(SessionProjector.project(events)),
      JSON.stringify(SessionProjector.project(events)),
    );
  });
});
