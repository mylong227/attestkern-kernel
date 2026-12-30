/**
 * wave7 补测 · 核心执行域残余（StepRunner / TurnRunner / CheckpointRollbackJournal）。
 *
 * 通过步骤结果、模型请求和会话事件检查流式回调、截断续写与工具结果。
 * 回合收尾检查记忆固化的触发条件，检查点恢复核对会话锁和实际事件。
 * 模型与工具使用内存端口，日志文件只写入独立临时目录。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { StepRunner } from '../../../../src/kernel/composition/stepRunner.ts';
import { TurnRunner } from '../../../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../../../src/kernel/core/turn/turnPolicy.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { CheckpointRollbackJournal } from '../../../../src/kernel/adapters/storage/checkpointRollbackJournal.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { FileLongTermMemory } from '../../../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { StepRunnerDeps } from '../../../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { FileSnapshot } from '../../../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { WorkspaceSnapshotPort } from '../../../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';

const roots: string[] = [];

const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** 单工具端口（listDirect 非空）。 */
class SingleToolPort implements ToolPort {
  public readonly name = 'single-tool';

  public list(): readonly never[] {
    return [];
  }

  public listDirect(): readonly ToolDefinition[] {
    return [{ name: 'read_file', description: '读取', parameters: { type: 'object', properties: {} } }];
  }

  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

const recorderOf = (sessionId = 's-core'): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId);

const stepOf = (
  model: ModelPort,
  recorder: SessionRecorder,
  extra: Partial<StepRunnerDeps> = {},
): StepRunner =>
  new StepRunner({
    model,
    tools: new SingleToolPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: recorder.sessionId(),
    ...extra,
  });

test('StepRunner：截断且空响应 ⇒ 放弃续写并如实标记（不执行半截工具调用）', async () => {
  const recorder = recorderOf('s-truncated-empty');
  const model: ModelPort = { name: 'always-length', generate: async () => ({ text: '', finishReason: 'length' }) };
  const step = stepOf(model, recorder);
  assert.equal(await step.run({ sessionId: recorder.sessionId(), workspaceRoot: process.cwd() }), 'text');
  const systems = recorder.allEvents().filter((event) => event.type === 'system');
  assert.equal(systems.length >= 1, true, '续写用尽必须留下 system 说明');
});

test('StepRunner：续写次数用尽仍截断 ⇒ 丢弃半截工具调用并返回文本', async () => {
  const recorder = recorderOf('s-truncated-exhausted');
  const model: ModelPort = {
    name: 'length-with-partial',
    generate: async () => ({
      text: 'half',
      finishReason: 'length',
      toolCalls: [{ id: 'c1', name: 'read_file', arguments: {} }],
    }),
  };
  const step = stepOf(model, recorder, { maxOutputRecoveries: 1 });
  assert.equal(await step.run({ sessionId: recorder.sessionId(), workspaceRoot: process.cwd() }), 'text');
  assert.deepEqual(step.toolCallsOfLastStep, []);
});

test('StepRunner：流式回调依次转发重置、正文和工具参数，统一使用当前会话', async () => {
  const recorder = recorderOf('s-stream');
  const events: string[] = [];
  const streamModel: ModelPort = {
    name: 'streaming',
    generate: async () => assert.fail('已接入流式端口，不应调用 generate'),
    stream: async (_request, handlers) => {
      handlers.onReset?.(2);
      handlers.onText('你好');
      handlers.onToolInput?.({ id: 't', sessionId: 'other', partialJson: '{"path":' });
      return { text: '完成' };
    },
  };
  const step = stepOf(streamModel, recorder, {
    live: {
      name: 'live',
      onTextDelta: (text, session) => events.push(`text:${session}:${text}`),
      onToolInput: delta => events.push(`tool-input:${delta.sessionId}:${delta.id}:${delta.partialJson}`),
      onStreamReset: (session, attempt) => events.push(`reset:${session}:${attempt}`),
    },
  });
  assert.equal(await step.run({ sessionId: recorder.sessionId(), workspaceRoot: rootOf() }), 'text');
  assert.deepEqual(events, ['reset:s-stream:2', 'text:s-stream:你好', 'tool-input:s-stream:t:{"path":']);
});

test('StepRunner：仅采集本步结果，按最新事件去重，非法状态和输出按失败与空串处理', async () => {
  const sessionId = 's-results';
  const history = new AppendOnlyEventLog();
  const calls = [
    { id: '42', name: 'read_file', arguments: { path: 'a' } },
    { id: 'c1', name: 'read_file', arguments: { path: 'b' } },
  ];
  let completed = 0;
  const recorder = new SessionRecorder(history, {
    name: 'damaged-results',
    emit: event => {
      if (event.type !== 'tool_result') return;
      completed += 1;
      if (completed !== calls.length) return;
      // 工具完成后，模拟存档中可能出现的重复、格式异常和无关结果。
      const extras = [
        { callId: 'c1', ok: true, output: '过时的成功结果' },
        { callId: 'c1', ok: 'yes', output: 5, name: 'wrong' },
        { callId: 'other', ok: true, output: '其他步骤' },
        { callId: 42, ok: true, output: '数字编号不得匹配字符串' },
      ];
      history.hydrate(extras.map((payload, index) => ({
        id: `extra-${index}`, type: 'tool_result', sessionId, timestamp: event.timestamp, payload,
      })));
    },
  }, sessionId);
  const model: ModelPort = { name: 'calls', generate: async () => ({ toolCalls: calls }) };
  const step = stepOf(model, recorder);
  assert.equal(await step.run({ sessionId, workspaceRoot: rootOf() }), 'tool');
  assert.deepEqual(step.toolCallsOfLastStep, calls);
  assert.equal(completed, 2);
  assert.deepEqual(step.toolResultsOfLastStep, [
    { name: 'read_file', ok: false, output: '' },
    { name: 'read_file', ok: true, output: 'ok' },
  ]);
});

test('StepRunner：预算收尾入口可显式进入（enterBudgetWrapUp / configureBudget）', () => {
  const recorder = recorderOf('s-budget-entry');
  const step = stepOf({ name: 'm', generate: async () => ({}) }, recorder);
  step.configureBudget(1_000, 100);
  step.enterBudgetWrapUp();
  assert.equal(step.measuredTokensOfTurn, 0);
});

const continueStep = async (fragments: readonly ModelOutput[]) => {
  const recorder = recorderOf('s-continuation');
  const requests: ModelRequest[] = [];
  const step = stepOf({
    name: 'scripted-continuation',
    generate: async request => {
      const reply = fragments[requests.length];
      assert.ok(reply, '不应额外请求续写');
      requests.push(request);
      return reply;
    },
  }, recorder);
  assert.equal(await step.run({ sessionId: recorder.sessionId(), workspaceRoot: rootOf() }), 'text');
  assert.equal(requests.length, fragments.length);
  const events = recorder.allEvents();
  assert.equal(events.some(event => event.type === 'tool_call'), false, '半截工具调用不得执行');
  return {
    requests,
    assistant: events.filter(event => event.type === 'assistant').map(event => event.payload),
    reasoning: events.filter(event => event.type === 'reasoning').map(event => event.payload),
  };
};

test('StepRunner：多次续写逐段传递上下文，最终正文直连、推理换行且只记录一次', async () => {
  const result = await continueStep([
    { text: '上', thinking: { text: '甲' }, finishReason: 'length' },
    { text: '中', reasoning: '乙', finishReason: 'length' },
    { text: '下', thinking: { text: '丙' }, reasoning: '旧字段' },
  ]);
  const history = result.requests[2]!.messages.filter(message => message.role === 'assistant');
  assert.deepEqual(history.map(message => [message.content, message.reasoningContent]), [['上', '甲'], ['中', '乙']]);
  assert.deepEqual(result.assistant, [{ content: '上中下', reasoning: '甲\n乙\n丙' }]);
  assert.deepEqual(result.reasoning, [{ content: '甲\n乙\n丙' }]);
});

test('StepRunner：只有一侧有内容时保留非空段，旧模型的推理字段也能合并', async () => {
  const partial = { toolCalls: [{ id: 'partial', name: 'read_file', arguments: {} }], finishReason: 'length' };
  const cases: ReadonlyArray<readonly [ModelOutput, ModelOutput, string, string]> = [
    [partial, { text: 'b', reasoning: '后' }, 'b', '后'],
    [{ ...partial, text: '', thinking: { text: '' } }, { text: 'b', thinking: { text: '后' } }, 'b', '后'],
    [{ text: 'a', reasoning: '前', finishReason: 'length' }, { reasoning: '' }, 'a', '前'],
    [{ text: 'a', thinking: { text: '前' }, finishReason: 'length' }, { text: '', thinking: { text: '' } }, 'a', '前'],
    [{ text: 'a', reasoning: '前', finishReason: 'length' }, { text: 'b', reasoning: '后' }, 'ab', '前\n后'],
  ];
  for (const [first, second, content, reasoning] of cases) {
    const result = await continueStep([first, second]);
    assert.deepEqual(result.assistant, [{ content, reasoning }]);
    assert.deepEqual(result.reasoning, [{ content: reasoning }]);
  }
});

test('StepRunner：续写返回空截断片段时停止，不重复发送已有正文', async () => {
  const result = await continueStep([
    { text: '已有正文', finishReason: 'length' },
    { text: '', finishReason: 'length' },
  ]);
  assert.deepEqual(result.assistant, [{ content: '已有正文' }]);
  assert.deepEqual(result.reasoning, []);
});

test('StepRunner：续写签名只随原推理片段回传，后续无推理时保留原签名', async () => {
  const first = { text: 'a', thinking: { text: '前', signature: 'first' }, finishReason: 'length' };
  const signed = await continueStep([first, { text: 'b', thinking: { text: '后', signature: 'last' } }]);
  const previous = signed.requests[1]!.messages.at(-2);
  assert.equal(previous?.reasoningContent, '前');
  assert.equal(previous?.reasoningSignature, 'first');
  assert.deepEqual(signed.assistant, [{ content: 'ab', reasoning: '后', reasoningSignature: 'last' }]);
  const unchanged = await continueStep([first, { text: 'b' }]);
  assert.deepEqual(unchanged.assistant, [{ content: 'ab', reasoning: '前', reasoningSignature: 'first' }]);
  const legacy = await continueStep([first, { text: 'b', reasoning: '后', reasoningSignature: 'last' }]);
  assert.deepEqual(legacy.assistant, signed.assistant);
  const combined = await continueStep([first, { text: 'b', reasoning: '后' }]);
  assert.deepEqual(combined.assistant, [{ content: 'ab', reasoning: '前\n后' }]);
});

test('TurnRunner：无事件时跳过记忆固化，正常回合向提取器传递当前会话', async () => {
  const workspaceRoot = rootOf();
  const recorder = recorderOf('s-memory');
  const context = { sessionId: recorder.sessionId(), workspaceRoot };
  const stepRunner = stepOf({ name: 'reply', generate: async () => ({ text: 'done' }) }, recorder);
  const consolidate = vi.fn(async (_events: readonly SessionEvent[], _sessionId: string) => 0);
  const memoryFile = join(workspaceRoot, 'memory.jsonl');
  const services = {
    extractor: { name: 'extractor', writeTargets: [memoryFile], consolidate },
    longTerm: new FileLongTermMemory(memoryFile),
  };
  const options = { stepRunner, recorder, policy: TurnPolicy.of({ maxSteps: 1 }), services };
  const requests = vi.spyOn(stepRunner, 'consolidateMemory');
  const run = vi.spyOn(stepRunner, 'run').mockResolvedValueOnce('text');
  const finalize = vi.spyOn(stepRunner, 'finalize').mockResolvedValueOnce('done');
  try {
    await new TurnRunner(options).run(context);
    assert.deepEqual(recorder.allEvents(), []);
    assert.equal(requests.mock.calls.length, 0);
    assert.equal(consolidate.mock.calls.length, 0);
  } finally {
    run.mockRestore();
    finalize.mockRestore();
    requests.mockRestore();
  }

  recorder.user('请记录这一回合');
  await new TurnRunner(options).run(context);
  assert.equal(consolidate.mock.calls.length, 1);
  const [events, sessionId] = consolidate.mock.calls[0]!;
  assert.equal(sessionId, context.sessionId);
  assert.ok(events.some(event => event.type === 'assistant' && event.sessionId === sessionId));
});

/** 事件（合法序列）。 */
const eventOf = (id: string, seq: number, sessionId = 'session'): SessionEvent => ({
  id,
  seq,
  type: 'user',
  sessionId,
  timestamp: '2026-12-06T00:00:00Z',
  payload: { text: id },
});

const snapshotterOf = (): WorkspaceSnapshotPort => ({
  name: 'stub',
  capture: async (): Promise<FileSnapshot> => ({ root: '.', entries: [] }),
  restore: async (): Promise<void> => undefined,
});

test('CheckpointRollbackJournal：恢复和应用都在指定会话锁内读写事件', async () => {
  const file = join(rootOf(), 'journal.json');
  const stored = new MemoryStorage();
  const locks: string[] = [];
  let owner: string | undefined;
  const storage: StoragePort = {
    name: 'checked-session-storage',
    withSessionLock: async (sessionId, operation) => {
      assert.equal(owner, undefined);
      owner = sessionId;
      locks.push(sessionId);
      try {
        return await operation();
      } finally {
        owner = undefined;
      }
    },
    load: async sessionId => {
      assert.equal(owner, sessionId, '读取原事件必须持有会话锁');
      return stored.load(sessionId);
    },
    save: async (sessionId, events) => {
      assert.equal(owner, sessionId, '写入事件必须持有会话锁');
      await stored.save(sessionId, events);
    },
  };
  const beforeEvents = [eventOf('before', 1)];
  const afterEvents = [eventOf('after', 1)];
  // 中断时存档必须是已记录的前像或后像，第三种历史由冲突用例覆盖。
  await stored.save('session', afterEvents);
  writeFileSync(file, JSON.stringify({ version: 1, phase: 'prepared', sessionId: 'session', beforeEvents, afterEvents }));
  const journal = new CheckpointRollbackJournal(file, storage, undefined, undefined);
  await journal.recover('session');
  assert.deepEqual(await stored.load('session'), beforeEvents);
  await journal.apply('session', afterEvents, undefined);
  assert.deepEqual(await stored.load('session'), afterEvents);
  assert.deepEqual(locks, ['session', 'session']);
  assert.equal(owner, undefined);
});

test('CheckpointRollbackJournal：未实现会话锁的后端也能应用并读回检查点', async () => {
  const root = rootOf();
  const stored = new MemoryStorage();
  const plain: StoragePort = {
    name: 'plain',
    load: id => stored.load(id),
    save: (id, events) => stored.save(id, events),
  };
  const journal = new CheckpointRollbackJournal(join(root, 'journal.json'), plain, undefined, root);
  const events = [eventOf('persisted', 1)];
  await journal.apply('session', events, undefined);
  await journal.recover('session');
  assert.deepEqual(await plain.load('session'), events);
});

test('CheckpointRollbackJournal：快照含不存在/已跳过/越界条目时的捕获口径', async () => {
  const root = rootOf();
  const storage = new MemoryStorage();
  const journal = new CheckpointRollbackJournal(join(root, 'journal.json'), storage, snapshotterOf(), root);
  await journal.apply('session', [], { root, entries: [{ relPath: 'missing.txt', content: null }] });
  await assert.rejects(journal.apply('session', [], {
    root,
    entries: [
      { relPath: 'missing.txt', content: null },
      { relPath: 'skipped.txt', content: null, skipped: true },
    ],
  }), { code: 'CONFLICT' });
  await assert.rejects(
    () =>
      journal.apply('session', [], {
        root,
        entries: [{ relPath: '../escape.txt', content: null }],
      }),
    /路径越界/u,
  );
});

test('CheckpointRollbackJournal：损坏日志（形状非法 / 他人会话事件 / 日志路径为目录）如实拒绝', async () => {
  const root = rootOf();
  const journalFile = join(root, 'journal.json');
  const journal = new CheckpointRollbackJournal(journalFile, new MemoryStorage(), snapshotterOf(), root);
  writeFileSync(journalFile, '{}', 'utf8');
  await assert.rejects(() => journal.recover('session'), /无效的检查点恢复日志/u);

  writeFileSync(
    journalFile,
    JSON.stringify({
      version: 1,
      phase: 'prepared',
      sessionId: 'session',
      beforeEvents: [eventOf('x', 1, 'other-session')],
      afterEvents: [],
      beforeFiles: undefined,
      afterFiles: undefined,
    }),
    'utf8',
  );
  await assert.rejects(() => journal.recover('session'), /其他会话事件/u);

  const directoryPath = join(root, 'journal-dir');
  mkdirSync(directoryPath, { recursive: true });
  const dirJournal = new CheckpointRollbackJournal(directoryPath, new MemoryStorage(), snapshotterOf(), root);
  await assert.rejects(() => dirJournal.recover('session'));
});

test('CheckpointRollbackJournal：容量上限非法直接拒绝；双写失败聚合原始错误', async () => {
  assert.throws(() => new CheckpointRollbackJournal('x', new MemoryStorage(), undefined, undefined, 0), /容量上限/u);
  const root = rootOf();
  const storage = new MemoryStorage();
  storage.save = async () => {
    throw new Error('磁盘不可用');
  };
  const journal = new CheckpointRollbackJournal(join(root, 'journal.json'), storage, undefined, root);
  await assert.rejects(() => journal.apply('session', [], undefined), AggregateError);
});
