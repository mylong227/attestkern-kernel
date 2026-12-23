/**
 * 覆盖率补测（final2 / core）：核心小模块的残余分支。
 *
 * 覆盖目标：
 *  - `AppendOnlyEventLog.eventsFrom`：`size >= 长度` 的空数组路径；
 *  - `EvidenceLedger.citationVerdictOf`：孤儿成功结果（无具名调用）不算证据；
 *  - `WorkflowMemoryRecorder.capture`：`tool_call` 载荷缺 name 时跳过；
 *  - `PreCompletionChecklist`：验证失败且 `exitCode === null` 的回灌文案；
 *  - `TurnTokenBudget.contextLimit`：未配置预算（limit = 0）返回 undefined；
 *  - `EventFactory.toolCall`：thoughtSignature 空串 / 非空两种写入分支；
 *  - `ToolCallPairs`：稀疏数组、重复调用/结果、非字符串 callId。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkflowMemoryEntry } from '../../../../src/contracts/ports/memory/workflowMemory/workflowMemoryEntry.ts';
import type { WorkflowMemoryPort } from '../../../../src/contracts/ports/memory/workflowMemory/workflowMemoryPort.ts';
import type { TestCommandRunner } from '../../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../src/contracts/ports/runtime/testRunOutcome.ts';
import { LongHorizonProtocol } from '../../../../src/kernel/autonomy/longHorizonProtocol.ts';
import { TokenEstimator } from '../../../../src/foundation/tokenEstimator.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { PreCompletionChecklist } from '../../../../src/kernel/autonomy/preCompletionChecklist.ts';
import { EventFactory } from '../../../../src/kernel/composition/eventFactory.ts';
import { EvidenceLedger } from '../../../../src/kernel/core/evidenceLedger.ts';
import { ToolCallPairs } from '../../../../src/kernel/core/toolCallPairs.ts';
import { ToolTargets } from '../../../../src/kernel/core/toolTargets.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { TurnTokenBudget } from '../../../../src/kernel/core/turn/turnTokenBudget.ts';
import { WorkflowMemoryRecorder } from '../../../../src/kernel/core/workflowMemoryRecorder.ts';

const factory = new EventFactory();
const SESSION = 'sess-final2-core';

/** 记录型 workflow memory：只收集 remember 调用。 */
class RecordingMemory implements WorkflowMemoryPort {
  public readonly remembered: Array<{ task: string; steps: readonly string[] }> = [];
  public async remember(task: string, steps: readonly string[]): Promise<void> {
    this.remembered.push({ task, steps });
  }
  public async recall(): Promise<readonly WorkflowMemoryEntry[]> {
    return [];
  }
}

/** 固定 verdict 的验证执行器。 */
class FixedRunner implements TestCommandRunner {
  private readonly outcome: TestRunOutcome;
  public constructor(outcome: TestRunOutcome) {
    this.outcome = outcome;
  }
  public async run(): Promise<TestRunOutcome> {
    return this.outcome;
  }
}

test('AppendOnlyEventLog.eventsFrom：size 不小于长度时返回空数组', () => {
  const log = new AppendOnlyEventLog();
  log.append(factory.user(SESSION, 'a'));
  assert.deepEqual(log.eventsFrom(1), []);
  assert.deepEqual(log.eventsFrom(9), []);
  assert.equal(log.eventsFrom(0).length, 1);
});

test('EvidenceLedger.citationVerdictOf：孤儿成功结果不构成证据', () => {
  const orphanSuccess = factory.toolResult(SESSION, 'orphan-call', true, 'wrote src/a.ts');
  const verdict = EvidenceLedger.citationVerdictOf([orphanSuccess], '结论见 src/a.ts');
  assert.deepEqual(verdict, { ok: true });
});

test('WorkflowMemoryRecorder.capture：缺 name 的 tool_call 跳过，步骤不足不落库', async () => {
  const memory = new RecordingMemory();
  const recorder = new WorkflowMemoryRecorder(memory);
  const nameless = { ...factory.user(SESSION, 'x'), type: 'tool_call' as const, payload: { callId: 'c1' } };
  const first = factory.toolCall(SESSION, 'c1', 'read_file', { path: 'src/a.ts' });
  const second = factory.toolCall(SESSION, 'c2', 'grep', { command: 'foo' });
  await recorder.capture('task', [nameless, first, second], true);
  assert.equal(memory.remembered.length, 1);
  assert.deepEqual(memory.remembered[0]?.steps, ['read_file src/a.ts', 'grep foo']);
});

test('PreCompletionChecklist：exitCode 为 null 时回灌 exit=null 文案', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-200a-'));
  try {
    const protocol = new LongHorizonProtocol({
      workspaceRoot: root,
      slug: 'sess-final2-core',
      verifyCommand: 'node verify.mjs',
      verificationRunner: new FixedRunner({ exitCode: null, output: 'no code', timedOut: false }),
      sessionId: SESSION,
    });
    const checklist = new PreCompletionChecklist({ protocol });
    const notice = await checklist.verify(SESSION);
    assert.notEqual(notice, undefined);
    assert.match(String(notice), /null/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('TurnTokenBudget.contextLimit：未配置预算时返回 undefined', () => {
  const budget = new TurnTokenBudget(new TokenEstimator());
  assert.equal(budget.contextLimit(), undefined);
  assert.equal(budget.contextLimit(100), undefined);
});

test('EventFactory.toolCall：thoughtSignature 空串不写入、非空写入', () => {
  const blank = factory.toolCall(SESSION, 'c1', 'read_file', {}, '');
  assert.equal('thoughtSignature' in (blank.payload as Record<string, unknown>), false);
  const signed = factory.toolCall(SESSION, 'c2', 'read_file', {}, 'sig-1');
  assert.equal((signed.payload as Record<string, unknown>)['thoughtSignature'], 'sig-1');
});

test('ToolCallPairs：稀疏数组、重复调用/结果、非字符串 callId 的索引口径', () => {
  const sparse = new Array<SessionEvent>(3);
  sparse[1] = factory.toolCall(SESSION, 'dup', 'read_file', {});
  sparse[2] = factory.toolCall(SESSION, 'dup', 'read_file', {});
  const pairs = ToolCallPairs.of(sparse);
  assert.equal(pairs.calls().length, 1);
  assert.equal(pairs.calls()[0]?.occurrences, 2);

  const numericCallId = {
    ...factory.toolCall(SESSION, 'dup', 'read_file', {}),
    payload: { callId: 42, name: 'read_file' },
  } as unknown as SessionEvent;
  assert.equal(ToolCallPairs.of([numericCallId]).calls().length, 0);

  const resultEvents: SessionEvent[] = [
    factory.toolResult(SESSION, 'dup', true, 'first'),
    factory.toolResult(SESSION, 'dup', true, 'second'),
    factory.toolResult(SESSION, '', false, undefined, 'empty-id'),
  ];
  const withResults = ToolCallPairs.of(resultEvents);
  assert.equal(withResults.duplicateResultCount(), 1);
  assert.equal(withResults.pairs().length, 0);
  assert.equal(withResults.results().length, 3);
  assert.equal(withResults.failedCount(), 1);

  const unknownPayload = { ...factory.toolResult(SESSION, 'x', true), payload: 'not-an-object' } as unknown as SessionEvent;
  const orphan = ToolCallPairs.of([unknownPayload]);
  assert.equal(orphan.results().length, 1);
  assert.equal(orphan.results()[0]?.callId, undefined);
  assert.equal(orphan.nameOf(undefined), undefined);
});

test('ToolTargets：无路径类工具的载荷缺失/非字符串回退工具名，合法载荷折成摘要', () => {
  const callOf = (code: unknown): { id: string; name: string; arguments: Record<string, unknown> } => ({
    id: 'c1',
    name: TOOL_NAMES.runCode,
    arguments: { code },
  });
  assert.deepEqual(ToolTargets.of(callOf(42)), [TOOL_NAMES.runCode]);
  assert.deepEqual(ToolTargets.of(callOf('')), [TOOL_NAMES.runCode]);
  assert.deepEqual(ToolTargets.of(callOf('a\n  b')), ['a b']);
});
