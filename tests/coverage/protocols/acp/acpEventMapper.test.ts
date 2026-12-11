/**
 * 覆盖率补测：`AcpEventMapper` 全事件分类映射。
 *
 * 断言口径 = 「事件 → ACP session/update」的**逐类可见性**：正文/思考链/工具/计划/提问/系统通知
 * 分别产出什么形状；不可映射的事件必须是空数组（不是伪造一条）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { EventType } from '../../../../src/contracts/ports/runtime/event/eventType.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { AcpEventMapper } from '../../../../src/protocols/acp/acpEventMapper.ts';

/** 造一条会话事件（正文/思考/工具……均以此为壳）。 */
const event = (type: EventType, payload: unknown, id = 'evt-1'): SessionEvent => ({
  id,
  type,
  sessionId: 'sess-cov-c',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

describe('AcpEventMapper 正文与思考', () => {
  test('user 事件只在 replay 时回显', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('user', { content: 'hello' })), []);
    assert.deepEqual(mapper.map(event('user', { content: 'hello' }), { replay: true }), [
      {
        sessionUpdate: 'user_message_chunk',
        messageId: 'evt-1',
        content: { type: 'text', text: 'hello' },
      },
    ]);
  });

  test('assistant：正文与思考链各成一条分片', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(
      event('assistant', { content: 'answer', reasoning: 'thinking' }),
    );
    assert.equal(updates.length, 2);
    assert.deepEqual(updates[0], {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'evt-1-thought',
      content: { type: 'text', text: 'thinking' },
    });
    assert.deepEqual(updates[1], {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'evt-1',
      content: { type: 'text', text: 'answer' },
    });
  });

  test('assistant：只有正文 / 只有思考 / 两者皆空', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('assistant', { content: 'only' })), [
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'evt-1',
        content: { type: 'text', text: 'only' },
      },
    ]);
    assert.deepEqual(mapper.map(event('assistant', { reasoning: 'only-thought' })), [
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'evt-1-thought',
        content: { type: 'text', text: 'only-thought' },
      },
    ]);
    assert.deepEqual(mapper.map(event('assistant', { content: 42, reasoning: null })), []);
    assert.deepEqual(mapper.map(event('assistant', 'not-an-object')), []);
    assert.deepEqual(mapper.map(event('assistant', ['array'])), []);
  });

  test('reasoning 事件 → agent_thought_chunk；空正文不产出', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('reasoning', { content: 'hmm' })), [
      {
        sessionUpdate: 'agent_thought_chunk',
        messageId: 'evt-1',
        content: { type: 'text', text: 'hmm' },
      },
    ]);
    assert.deepEqual(mapper.map(event('reasoning', { content: '' })), []);
    assert.deepEqual(mapper.map(event('reasoning', {})), []);
  });
});

describe('AcpEventMapper 工具调用', () => {
  test('tool_call → pending，标题优先取参数目标', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(
      event('tool_call', { callId: 'c1', name: TOOL_NAMES.shell, args: { command: 'ls -la' } }),
    );
    assert.deepEqual(updates, [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        title: 'shell: ls -la',
        name: 'shell',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'ls -la' },
      },
    ]);
  });

  test('tool_call：缺 callId 丢弃；args 非对象回落空对象', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('tool_call', { name: 'x' })), []);
    const updates = mapper.map(
      event('tool_call', { callId: 'c2', name: '', args: 'not-record' }),
    );
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0], {
      sessionUpdate: 'tool_call',
      toolCallId: 'c2',
      title: 'tool_call',
      name: '',
      kind: 'other',
      status: 'pending',
      rawInput: {},
    });
  });

  test('tool_call：标题候选键按顺序兜底，超长目标截断到 160', () => {
    const mapper = new AcpEventMapper();
    const candidates: readonly (readonly [Record<string, unknown>, string])[] = [
      [{ path: '/tmp/a' }, 'read_file: /tmp/a'],
      [{ url: 'https://x.test' }, 'web_fetch: https://x.test'],
      [{ goal: 'do it' }, 'run_goal: do it'],
      [{ prompt: 'p' }, 'ask_user: p'],
      [{ file: 'f.txt' }, 'write_file: f.txt'],
      [{ query: 'q' }, 'web_search: q'],
    ];
    for (const [args, expected] of candidates) {
      const updates = mapper.map(
        event('tool_call', {
          callId: `c-${expected}`,
          name: expected.split(':')[0],
          args,
        }),
      );
      assert.equal(updates.length, 1);
      assert.equal(updates[0]?.sessionUpdate, 'tool_call');
      assert.equal((updates[0] as { title: string }).title, expected);
    }
    const long = mapper.map(
      event('tool_call', {
        callId: 'c-long',
        name: 'shell',
        args: { command: 'x'.repeat(300) },
      }),
    );
    assert.equal((long[0] as { title: string }).title, `shell: ${'x'.repeat(160)}`);
  });

  test('tool_call：目标为空白/非字符串时只用工具名', () => {
    const mapper = new AcpEventMapper();
    const blank = mapper.map(
      event('tool_call', { callId: 'c1', name: 'shell', args: { command: '   ' } }),
    );
    assert.equal((blank[0] as { title: string }).title, 'shell');
    const numeric = mapper.map(
      event('tool_call', { callId: 'c2', name: 'shell', args: { command: 7 } }),
    );
    assert.equal((numeric[0] as { title: string }).title, 'shell');
    const anonymous = mapper.map(
      event('tool_call', { callId: 'c3', name: '', args: { command: 'pwd' } }),
    );
    assert.equal((anonymous[0] as { title: string }).title, 'tool_call: pwd');
  });

  test('工具名 → ACP 类别（read/edit/execute/fetch/think/other 全覆盖）', () => {
    const mapper = new AcpEventMapper();
    const cases: readonly (readonly [string, string])[] = [
      [TOOL_NAMES.readFile, 'read'],
      [TOOL_NAMES.listDir, 'read'],
      [TOOL_NAMES.glob, 'read'],
      [TOOL_NAMES.grep, 'read'],
      [TOOL_NAMES.recall, 'read'],
      [TOOL_NAMES.memorySearch, 'read'],
      [TOOL_NAMES.planRead, 'read'],
      [TOOL_NAMES.todoRead, 'read'],
      [TOOL_NAMES.spillRead, 'read'],
      [TOOL_NAMES.writeFile, 'edit'],
      [TOOL_NAMES.edit, 'edit'],
      [TOOL_NAMES.applyPatch, 'edit'],
      [TOOL_NAMES.patchCandidates, 'edit'],
      [TOOL_NAMES.shell, 'execute'],
      [TOOL_NAMES.shellJob, 'execute'],
      [TOOL_NAMES.shellInteractive, 'execute'],
      [TOOL_NAMES.runCode, 'execute'],
      [TOOL_NAMES.webSearch, 'fetch'],
      [TOOL_NAMES.webFetch, 'fetch'],
      [TOOL_NAMES.askUser, 'think'],
      [TOOL_NAMES.planWrite, 'think'],
      [TOOL_NAMES.planPresent, 'think'],
      ['unknown_tool', 'other'],
    ];
    for (const [name, kind] of cases) {
      const updates = mapper.map(event('tool_call', { callId: `c-${name}`, name }));
      assert.equal((updates[0] as { kind: string }).kind, kind, name);
    }
  });
});

describe('AcpEventMapper 工具结果', () => {
  test('tool_result：成功带输出 → completed + 标题（来自 tool_call 登记）', () => {
    const mapper = new AcpEventMapper();
    mapper.map(event('tool_call', { callId: 'c1', name: 'shell', args: { command: 'ls' } }));
    const updates = mapper.map(
      event('tool_result', { callId: 'c1', ok: true, output: 'file.txt' }),
    );
    assert.deepEqual(updates, [
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'completed',
        title: 'shell',
        content: [{ type: 'content', content: { type: 'text', text: 'file.txt' } }],
        rawOutput: 'file.txt',
      },
    ]);
    // 配对后登记被释放：同一结果再次映射不再有标题。
    const again = mapper.map(
      event('tool_result', { callId: 'c1', ok: true, output: 'file.txt' }),
    );
    assert.equal('title' in (again[0] as object), false);
  });

  test('tool_result：成功无输出 → 无 content，rawOutput 为空串', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(event('tool_result', { callId: 'c9', ok: true, output: '' }));
    assert.deepEqual(updates, [
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c9',
        status: 'completed',
        rawOutput: '',
      },
    ]);
  });

  test('tool_result：失败带 error / 不带 error 的兜底文案', () => {
    const mapper = new AcpEventMapper();
    const withError = mapper.map(
      event('tool_result', { callId: 'c1', ok: false, error: 'boom' }),
    );
    assert.deepEqual(withError, [
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: 'boom' } }],
        rawOutput: 'boom',
      },
    ]);
    const withoutError = mapper.map(event('tool_result', { callId: 'c2', ok: false }));
    assert.deepEqual(withoutError, [
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c2',
        status: 'failed',
        content: [{ type: 'content', content: { type: 'text', text: '工具执行失败' } }],
        rawOutput: '',
      },
    ]);
  });

  test('tool_result：缺 callId 丢弃；未知 callId 不带标题', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('tool_result', { ok: true })), []);
    const updates = mapper.map(event('tool_result', { callId: 'ghost', ok: true, output: 'x' }));
    assert.equal(updates.length, 1);
    assert.equal((updates[0] as { status: string }).status, 'completed');
    assert.equal('title' in (updates[0] as object), false);
  });

  test('reset 清空工具名缓存', () => {
    const mapper = new AcpEventMapper();
    mapper.map(event('tool_call', { callId: 'c1', name: 'shell', args: {} }));
    mapper.reset();
    const updates = mapper.map(event('tool_result', { callId: 'c1', ok: true, output: 'x' }));
    assert.equal('title' in (updates[0] as object), false);
  });
});

describe('AcpEventMapper 计划与待办', () => {
  test('todo：合法条目 + 状态归一（未知状态 → pending）', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(
      event('todo', {
        todos: [
          { content: 'a', status: 'completed' },
          { content: 'b', status: 'in_progress' },
          { content: 'c', status: 'whatever' },
          { content: '', status: 'completed' },
          'not-an-object',
          null,
        ],
      }),
    );
    assert.deepEqual(updates, [
      {
        sessionUpdate: 'plan',
        entries: [
          { content: 'a', priority: 'medium', status: 'completed' },
          { content: 'b', priority: 'medium', status: 'in_progress' },
          { content: 'c', priority: 'medium', status: 'pending' },
        ],
      },
    ]);
  });

  test('todo：非数组 / 空数组 / 全部丢弃 → 不产出', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('todo', { todos: 'nope' })), []);
    assert.deepEqual(mapper.map(event('todo', { todos: [] })), []);
    assert.deepEqual(mapper.map(event('todo', { todos: [null, 1, { content: 3 }] })), []);
    assert.deepEqual(mapper.map(event('todo', {})), []);
  });

  test('plan：done → completed，其余 → pending', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(
      event('plan', {
        title: 'T',
        steps: [
          { description: 'one', status: 'done' },
          { description: 'two', status: 'running' },
          { description: '', status: 'done' },
        ],
      }),
    );
    assert.deepEqual(updates, [
      {
        sessionUpdate: 'plan',
        entries: [
          { content: 'one', priority: 'high', status: 'completed' },
          { content: 'two', priority: 'high', status: 'pending' },
        ],
      },
    ]);
  });

  test('plan：非数组 / 空数组 → 不产出', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('plan', { steps: {} })), []);
    assert.deepEqual(mapper.map(event('plan', { steps: [] })), []);
    assert.deepEqual(mapper.map(event('plan', {})), []);
  });
});

describe('AcpEventMapper 提问与系统通知', () => {
  test('question：渲染题号/标题/多选/选项', () => {
    const mapper = new AcpEventMapper();
    const updates = mapper.map(
      event('question', {
        questions: [
          {
            header: '选择',
            question: '继续吗？',
            multiSelect: true,
            options: [{ label: '是' }, { label: '' }, null, 'bad'],
          },
          { question: '第二个问题', options: 'not-array' },
          { header: '无正文', question: 42 },
          null,
          'bad',
        ],
      }),
    );
    assert.equal(updates.length, 1);
    const chunk = updates[0] as { content: { text: string } };
    assert.equal(
      chunk.content.text,
      ['【等待你的回答】', '1. （选择）继续吗？（可多选）', '   · 是', '2. 第二个问题', '3. （无正文）'].join('\n'),
    );
  });

  test('question：缺 questions / 空数组 / 非数组 → 不产出', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('question', {})), []);
    assert.deepEqual(mapper.map(event('question', { questions: [] })), []);
    assert.deepEqual(mapper.map(event('question', { questions: 'x' })), []);
  });

  test('system：只转发【】前缀的用户可见通知', () => {
    const mapper = new AcpEventMapper();
    assert.deepEqual(mapper.map(event('system', { content: '【预算熔断】停' })), [
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'evt-1-system',
        content: { type: 'text', text: '【预算熔断】停' },
      },
    ]);
    assert.deepEqual(mapper.map(event('system', { content: '内部规划指令' })), []);
    assert.deepEqual(mapper.map(event('system', {})), []);
  });

  test('不可映射的事件类型一律空数组', () => {
    const mapper = new AcpEventMapper();
    for (const type of ['model', 'turn_diff', 'rollback', 'audit', 'session_meta'] as const) {
      assert.deepEqual(mapper.map(event(type, { content: 'x' })), [], type);
    }
  });
});
