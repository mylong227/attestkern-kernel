/**
 * wave7 补测 · 核心执行域残余（StepRunner / TurnRunner / CheckpointRollbackJournal）。
 *
 * - `StepRunner`：截断且空响应即放弃续写、续写次数用尽如实标记、流式 onReset 回调、
 *   工具结果逆序扫描的非字符串载荷、续写上下文与文本和推理事件；
 * - `TurnRunner`：无事件时蒸馏直接返回（白盒）、有工作区变更但结论无引用 ⇒ unverified；
 * - `CheckpointRollbackJournal`：会话锁包装、ENOENT 快照条目、已跳过条目、越界路径、
 *   损坏日志（形状/他人会话事件/日志路径为目录）、双写失败聚合错误；
 * - `AgentStepAssembler`：检索供给的 estimator/audit 回调（另文件以桩驱动）。
 *
 * 全部内存桩；不触网、不落盘（临时目录用 `attestkern-cov-y-` 前缀）。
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
import type { ModelOutput, ModelPort, ModelRequest } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { StepRunnerDeps } from '../../../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { StepOutcome } from '../../../../src/kernel/core/stepTypes/stepOutcome.ts';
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
  } as StepRunnerDeps);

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

test('StepRunner：流式 onReset / onText / onToolInput 回调全部接线', async () => {
  const recorder = recorderOf('s-stream');
  const events: string[] = [];
  const streamModel = {
    name: 'streaming',
    generate: async () => {
      throw new Error('不应走 generate');
    },
    stream: {
      call: async (
        _model: ModelPort,
        _request: ModelRequest,
        handlers: {
          onText?: (text: string) => void;
          onToolInput?: (delta: { readonly id: string; readonly delta: string }) => void;
          onReset?: (attempt: number) => void;
        },
      ): Promise<ModelOutput> => {
        handlers.onReset?.(2);
        handlers.onText?.('你好');
        handlers.onToolInput?.({ id: 't', delta: 'd' });
        return { text: '完成' };
      },
    },
  } as unknown as ModelPort;
  const step = stepOf(streamModel, recorder, {
    live: {
      onTextDelta: (text: string) => events.push(`text:${text}`),
      onToolInput: () => events.push('tool-input'),
      onStreamReset: (_session: string, attempt: number) => events.push(`reset:${String(attempt)}`),
    },
  } as unknown as Partial<StepRunnerDeps>);
  assert.equal(await step.run({ sessionId: recorder.sessionId(), workspaceRoot: process.cwd() }), 'text');
  assert.deepEqual(events, ['reset:2', 'text:你好', 'tool-input']);
});

test('StepRunner：工具结果逆序扫描丢弃畸形载荷（非字符串 callId / 非布尔 ok）', () => {
  const events: SessionEvent[] = [
    { type: 'tool_result', sessionId: 's', payload: { callId: 42 } } as unknown as SessionEvent,
    { type: 'tool_result', sessionId: 's', payload: { callId: 'other', ok: true } } as unknown as SessionEvent,
    { type: 'tool_result', sessionId: 's', payload: { callId: 'c1', ok: 'yes', output: 5 } } as unknown as SessionEvent,
  ];
  const recorder = {
    sessionId: () => 's',
    allEvents: () => events,
    system: () => undefined,
    assistant: () => undefined,
    reasoning: () => undefined,
    usage: () => undefined,
  };
  const step = stepOf({ name: 'm', generate: async () => ({}) }, recorder as unknown as SessionRecorder);
  const internals = step as unknown as {
    collectToolResults(calls: readonly { readonly id: string; readonly name: string }[]): readonly {
      readonly name: string;
      readonly ok: boolean;
      readonly output: string;
    }[];
  };
  const results = internals.collectToolResults([{ id: 'c1', name: 'read_file' }]);
  assert.deepEqual(results, [{ name: 'read_file', ok: false, output: '' }]);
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

test('TurnRunner：蒸馏前无任何事件 ⇒ 直接返回（白盒，且不调用蒸馏器）', async () => {
  const recorder = {
    sessionId: () => 's-empty',
    allEvents: () => [],
    system: () => undefined,
    assistant: () => undefined,
    user: () => undefined,
    reasoning: () => undefined,
    usage: () => undefined,
    toolCall: () => undefined,
    toolResult: () => undefined,
    eventsSinceTurnStart: () => [],
  };
  const consolidate = vi.fn(async () => undefined);
  const runner = new TurnRunner({
    stepRunner: {
      run: async (): Promise<StepOutcome> => 'text',
      configureBudget: () => undefined,
      completedRequests: 0,
      finalize: async () => 'done',
      rewindCompactionState: () => undefined,
      measuredTokensOfTurn: 0,
      nearSoftTokenBudget: false,
      usageOfLastStep: undefined,
      contextOfLastStep: undefined,
      gapOfLastStep: undefined,
      toolCallsOfLastStep: [],
      toolResultsOfLastStep: [],
    } as never,
    recorder: recorder as unknown as SessionRecorder,
    policy: TurnPolicy.of({ maxSteps: 1 }),
    services: { extractor: { consolidate } as never, longTerm: {} as never },
  });
  const internals = runner as unknown as { consolidateMemory(): Promise<void> };
  await internals.consolidateMemory();
  assert.equal(consolidate.mock.calls.length, 0, '无事件时不得调用蒸馏器');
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

test('CheckpointRollbackJournal：storage 提供 withSessionLock 时在会话锁内执行', async () => {
  const storage = new MemoryStorage();
  const locks: string[] = [];
  (storage as unknown as { withSessionLock: unknown }).withSessionLock = async (
    sessionId: string,
    body: () => Promise<void>,
  ): Promise<void> => {
    locks.push(sessionId);
    return body();
  };
  const journal = new CheckpointRollbackJournal(join(rootOf(), 'journal.json'), storage, undefined, undefined);
  await journal.recover('session');
  await journal.apply('session', [], undefined);
  assert.equal(locks.length >= 2, true, 'recover 与 apply 都必须经会话锁');
  assert.equal(locks.every((entry) => entry === 'session'), true);
});

test('CheckpointRollbackJournal：storage 无 withSessionLock 时直接执行（零锁后端）', async () => {
  const root = rootOf();
  const plain = {
    load: async () => [],
    save: async () => undefined,
  } as unknown as ConstructorParameters<typeof CheckpointRollbackJournal>[1];
  const journal = new CheckpointRollbackJournal(join(root, 'journal.json'), plain, undefined, root);
  await journal.apply('session', [], undefined);
  await journal.recover('session');
});

test('CheckpointRollbackJournal：快照含不存在/已跳过/越界条目时的捕获口径', async () => {
  const root = rootOf();
  const storage = new MemoryStorage();
  const journal = new CheckpointRollbackJournal(join(root, 'journal.json'), storage, snapshotterOf(), root);
  await journal.apply('session', [], {
    root,
    entries: [
      { relPath: 'missing.txt', content: null },
      { relPath: 'skipped.txt', content: null, skipped: true },
    ],
  });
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
