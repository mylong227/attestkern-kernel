/**
 * 工具调用 / 结果配对的收敛判据（2026-11-08 审计 P2）。
 *
 * 背景：同一套「`callId -> name` + `tool_result` 配对 + `ok` 语义」曾手写在四处且已漂移
 * （`EvidenceLedger.summarize` / `StepRunner.collectToolResults` /
 * `LongHorizonCoordinator.toolFailuresOf` / `InterruptedToolCalls.pendingOf`）。
 * 收敛到 `ToolCallPairs` 后，本文件用**同一张场景表**同时钉住四处的既有输出：
 * 未配对调用、失败配对、成功配对、重复 callId、重复结果、回滚墓碑、乱序结果、孤儿结果、
 * 旧存档缺 `ok`。任何一处口径被改回去（例如把 `ok !== false` 与 `ok === true` 混用、
 * 或让墓碑伪造结果）都会在对应行变红。
 *
 * `StepRunner.collectToolResults` 是私有方法（公开路径要跑完整 门禁→沙箱→执行 链路），
 * 这里用真实 `StepRunner`（真实 `SessionRecorder` + 最小端口桩）构造后经类型探针调用，
 * 不复制其实现。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { EventPort } from '../../src/contracts/ports/runtime/eventPort.ts';
import type { RepoMapContextEnginePort } from '../../src/contracts/ports/context/repoMapContextEnginePort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { EvidenceLedger, type EvidenceSummary } from '../../src/kernel/core/evidenceLedger.ts';
import {
  LongHorizonCoordinator,
  type LongHorizonToolFailures,
} from '../../src/kernel/autonomy/longHorizonCoordinator.ts';
import {
  InterruptedToolCalls,
  type InterruptedToolCall,
} from '../../src/kernel/core/interruptedToolCalls.ts';
import { ToolCallPairs } from '../../src/kernel/core/toolCallPairs.ts';
import { ToolCallPairing } from '../../src/kernel/core/loop/toolCallPairing.ts';
import type { LoopResultObservation } from '../../src/kernel/core/loop/loopGuard.ts';

/** 场景事件的会话 id（事件工厂要求；跨场景复用无冲突）。 */
const SESSION_ID = 'sess-tool-call-pairs';

/** 丢弃事件的端口（本用例不观察广播）。 */
class SilentPort implements EventPort {
  public readonly name = 'silent';

  /**
   * @returns 无返回值。
   */
  public emit(): void {
    // 丢弃
  }
}

/** 恒答文本的模型端口（`StepRunner` 构造期只读 `name`，不会触发请求）。 */
class IdleModel implements ModelPort {
  public readonly name = 'idle';

  /**
   * @returns 固定文本输出。
   */
  public async generate(): Promise<ModelOutput> {
    return { text: 'idle' };
  }
}

/** 空工具端口（`StepRunner` 构造期不列举工具）。 */
class EmptyTools implements ToolPort {
  public readonly name = 'empty';

  /**
   * @returns 空工具表。
   */
  public list(): readonly ToolDefinition[] {
    return [];
  }

  /**
   * @returns 恒成功占位结果。
   */
  public async execute(): Promise<ToolResult> {
    return { callId: '', ok: true };
  }
}

/** 恒放行审批端口。 */
class AllowApprovals implements ApprovalPort {
  public readonly name = 'allow';

  /**
   * @returns `allow`。
   */
  public async decide(): Promise<'allow'> {
    return 'allow';
  }
}

/** 恒放行沙箱端口。 */
class AllowSandbox implements SandboxPort {
  public readonly name = 'allow';

  /**
   * @returns `{ allowed: true }`。
   */
  public async check(): Promise<{ readonly allowed: true }> {
    return { allowed: true };
  }
}

/** 空 repo-map 引擎端口（构造期不检索）。 */
class EmptyRepoMap implements RepoMapContextEnginePort {
  /**
   * @returns 无上下文。
   */
  public getRepoMapContext(): string | null {
    return null;
  }

  /**
   * @returns 无上下文。
   */
  public async getHybridRepoMapContext(): Promise<string | null> {
    return null;
  }

  /**
   * @returns 无返回值。
   */
  public invalidate(): void {
    // 无缓存
  }
}

/** `StepRunner` 私有方法探针（只为在单测里读配对结果，不复制实现）。 */
interface StepRunnerProbe {
  collectToolResults(calls: readonly ToolCall[]): LoopResultObservation[];
}

/** 调用工厂：拼一条本步工具调用。 */
const callOf = (id: string, name: string): ToolCall => ({ id, name, arguments: {} });

/** 调事件工厂：成功/失败结果。 */
const resultOf = (callId: string, ok: boolean, output?: string): SessionEvent =>
  eventFactory.toolResult(SESSION_ID, callId, ok, output, ok ? undefined : 'boom');

/** 旧存档结果：payload 只有 callId，没有 `ok` 字段（事实源里存在这种历史）。 */
const legacyResultOf = (callId: string): SessionEvent => ({
  id: `legacy-${callId}`,
  type: 'tool_result',
  sessionId: SESSION_ID,
  timestamp: new Date(0).toISOString(),
  payload: { callId },
});

/**
 * 用真实 `StepRunner` 调私有配对方法（真实记录器 + 最小端口桩）。
 * @param events 事件切片（先 hydrate 进记录器）。
 * @param calls 本步工具调用。
 * @returns 与旧实现逐位相同的观测序列。
 */
const collectedOf = (
  events: readonly SessionEvent[],
  calls: readonly ToolCall[],
): readonly LoopResultObservation[] => {
  const log = new AppendOnlyEventLog();
  log.hydrate(events);
  const recorder = new SessionRecorder(log, new SilentPort(), SESSION_ID);
  const runner = new StepRunner({
    model: new IdleModel(),
    tools: new EmptyTools(),
    approvals: new AllowApprovals(),
    sandbox: new AllowSandbox(),
    recorder,
    sessionId: SESSION_ID,
    repoMapContext: new EmptyRepoMap(),
  });
  return (runner as unknown as StepRunnerProbe).collectToolResults(calls);
};

/** 一个场景：事件 + 本步调用 + 四处调用点各自的既有输出。 */
interface Scenario {
  readonly name: string;
  readonly events: readonly SessionEvent[];
  readonly stepCalls: readonly ToolCall[];
  readonly expected: {
    readonly callIds: readonly string[];
    readonly callNames: readonly (string | undefined)[];
    readonly pendingIds: readonly string[];
    /** 每个配对的首条结果 `ok`（无结果 = undefined）。 */
    readonly resultOks: readonly (boolean | undefined)[];
    readonly successfulNames: readonly string[];
    readonly failedNames: readonly string[];
    readonly failedCount: number;
    readonly nonSuccessCount: number;
    readonly namedCallCount: number;
    readonly duplicateResultCount: number;
    readonly ledger: EvidenceSummary;
    readonly failures: LongHorizonToolFailures;
    readonly interrupted: readonly InterruptedToolCall[];
    readonly collected: readonly LoopResultObservation[];
  };
}

/** 三处静态调用点 + 配对类的期望值（四处输出同表钉住）。 */
const scenarioOf = (
  name: string,
  events: readonly SessionEvent[],
  stepCalls: readonly ToolCall[],
  expected: Scenario['expected'],
): Scenario => ({ name, events, stepCalls, expected });

/** 场景表（顺序即文档顺序；每行独立，互不共享可变状态）。 */
const SCENARIOS: readonly Scenario[] = [
  scenarioOf('空切片：四个调用点都返回空', [], [], {
    callIds: [],
    callNames: [],
    pendingIds: [],
    resultOks: [],
    successfulNames: [],
    failedNames: [],
    failedCount: 0,
    nonSuccessCount: 0,
    namedCallCount: 0,
    duplicateResultCount: 0,
    ledger: {
      hasToolCalls: false,
      hasSuccessfulTool: false,
      hasToolResults: false,
      successfulTools: [],
      failedTools: 0,
    },
    failures: { count: 0, names: [] },
    interrupted: [],
    collected: [],
  }),
  scenarioOf(
    '未配对调用：pending 可见、无证据、无失败',
    [eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {})],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['read_file'],
      pendingIds: ['c1'],
      resultOks: [undefined],
      successfulNames: [],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: false,
        hasToolResults: false,
        successfulTools: [],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [{ callId: 'c1', name: 'read_file' }],
      collected: [],
    },
  ),
  scenarioOf(
    '失败配对：ok 严格为 false 才算失败，输出空串',
    [eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {}), resultOf('c1', false)],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['read_file'],
      pendingIds: [],
      resultOks: [false],
      successfulNames: [],
      failedNames: ['read_file'],
      failedCount: 1,
      nonSuccessCount: 1,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: false,
        hasToolResults: true,
        successfulTools: [],
        failedTools: 1,
      },
      failures: { count: 1, names: ['read_file'] },
      interrupted: [],
      collected: [{ name: 'read_file', ok: false, output: '' }],
    },
  ),
  scenarioOf(
    '成功配对：输出原文透传，成功工具按名去重',
    [eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {}), resultOf('c1', true, '内容')],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['read_file'],
      pendingIds: [],
      resultOks: [true],
      successfulNames: ['read_file'],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: true,
        hasToolResults: true,
        successfulTools: ['read_file'],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [],
      collected: [{ name: 'read_file', ok: true, output: '内容' }],
    },
  ),
  scenarioOf(
    '重复 callId：聚合成一条、名字取最后一次带名字的调用、条数上报',
    [
      eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {}),
      eventFactory.toolCall(SESSION_ID, 'c1', 'write_file', {}),
      resultOf('c1', true, 'ok'),
    ],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['write_file'],
      pendingIds: [],
      resultOks: [true],
      successfulNames: ['write_file'],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: true,
        hasToolResults: true,
        successfulTools: ['write_file'],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [],
      // 名字来自**本步调用表**（不是事件里的名字）：旧实现同样用 `calls` 建表。
      collected: [{ name: 'read_file', ok: true, output: 'ok' }],
    },
  ),
  scenarioOf(
    '重复结果：配对取首条、计数上报；三处调用点各自口径不变',
    [
      eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {}),
      resultOf('c1', true, 'first'),
      resultOf('c1', false),
    ],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['read_file'],
      pendingIds: [],
      resultOks: [true],
      successfulNames: ['read_file'],
      failedNames: ['read_file'],
      failedCount: 1,
      nonSuccessCount: 1,
      namedCallCount: 1,
      duplicateResultCount: 1,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: true,
        hasToolResults: true,
        successfulTools: ['read_file'],
        failedTools: 1,
      },
      failures: { count: 1, names: ['read_file'] },
      interrupted: [],
      // 逆序扫描先命中**最后一条**结果（旧实现同样是「事件顺序的逆序」）。
      collected: [{ name: 'read_file', ok: false, output: '' }],
    },
  ),
  scenarioOf(
    '回滚墓碑：自包含事件不是 tool_result，不伪造结果、不伪造失败',
    [
      eventFactory.toolCall(SESSION_ID, 'c0', 'checkpoint', {}),
      resultOf('c0', true, 'cp1'),
      eventFactory.rollback(SESSION_ID, 'cRb', true, '已回滚到检查点 cp1'),
    ],
    [callOf('cRb', 'rollback')],
    {
      callIds: ['c0'],
      callNames: ['checkpoint'],
      pendingIds: [],
      resultOks: [true],
      successfulNames: ['checkpoint'],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: true,
        hasToolResults: true,
        successfulTools: ['checkpoint'],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [],
      collected: [],
    },
  ),
  scenarioOf(
    '回滚墓碑 + 悬空调用：墓碑不算配对结果（旧实现同样仍报 pending）',
    [
      eventFactory.toolCall(SESSION_ID, 'c2', 'rollback', {}),
      eventFactory.rollback(SESSION_ID, 'c2', true, '已回滚到检查点'),
    ],
    [callOf('c2', 'rollback')],
    {
      callIds: ['c2'],
      callNames: ['rollback'],
      pendingIds: ['c2'],
      resultOks: [undefined],
      successfulNames: [],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: false,
        hasToolResults: false,
        successfulTools: [],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [{ callId: 'c2', name: 'rollback' }],
      collected: [],
    },
  ),
  scenarioOf(
    '乱序结果 + 孤儿成功结果：成功按名去重、孤儿不算证据、失败归名',
    [
      eventFactory.toolCall(SESSION_ID, 'c1', 'alpha', {}),
      eventFactory.toolCall(SESSION_ID, 'c2', 'beta', {}),
      resultOf('c2', true, 'B'),
      resultOf('cX', true, 'orphan'),
      resultOf('c1', false),
    ],
    [callOf('c1', 'alpha'), callOf('c2', 'beta')],
    {
      callIds: ['c1', 'c2'],
      callNames: ['alpha', 'beta'],
      pendingIds: [],
      resultOks: [false, true],
      successfulNames: ['beta'],
      failedNames: ['alpha'],
      failedCount: 1,
      nonSuccessCount: 1,
      namedCallCount: 2,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: true,
        hasToolResults: true,
        successfulTools: ['beta'],
        failedTools: 1,
      },
      failures: { count: 1, names: ['alpha'] },
      interrupted: [],
      // 逆序：c1 的失败结果（事件更晚）先于 c2 的成功结果。
      collected: [
        { name: 'alpha', ok: false, output: '' },
        { name: 'beta', ok: true, output: 'B' },
      ],
    },
  ),
  scenarioOf(
    '孤儿失败结果：长时程计失败并归 unknown，证据账本只记「有结果」',
    [resultOf('cX', false)],
    [],
    {
      callIds: [],
      callNames: [],
      pendingIds: [],
      resultOks: [],
      successfulNames: [],
      failedNames: ['unknown'],
      failedCount: 1,
      nonSuccessCount: 1,
      namedCallCount: 0,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: false,
        hasSuccessfulTool: false,
        hasToolResults: true,
        successfulTools: [],
        failedTools: 1,
      },
      failures: { count: 1, names: ['unknown'] },
      interrupted: [],
      collected: [],
    },
  ),
  scenarioOf(
    '空 callId：计入调用数（账本口径），但不是可回写的配对键（不补录）',
    [eventFactory.toolCall(SESSION_ID, '', 'read_file', {}), eventFactory.toolCall(SESSION_ID, 'c2', 'grep', {})],
    [],
    {
      callIds: ['', 'c2'],
      callNames: ['read_file', 'grep'],
      pendingIds: ['c2'],
      resultOks: [undefined, undefined],
      successfulNames: [],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 0,
      namedCallCount: 2,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: false,
        hasToolResults: false,
        successfulTools: [],
        failedTools: 0,
      },
      failures: { count: 0, names: [] },
      interrupted: [{ callId: 'c2', name: 'grep' }],
      collected: [],
    },
  ),
  scenarioOf(
    '旧存档结果缺 ok：账本算「有结果」、长时程不算失败、配对 ok=false',
    [eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', {}), legacyResultOf('c1')],
    [callOf('c1', 'read_file')],
    {
      callIds: ['c1'],
      callNames: ['read_file'],
      pendingIds: [],
      resultOks: [false],
      successfulNames: [],
      failedNames: [],
      failedCount: 0,
      nonSuccessCount: 1,
      namedCallCount: 1,
      duplicateResultCount: 0,
      ledger: {
        hasToolCalls: true,
        hasSuccessfulTool: false,
        hasToolResults: true,
        successfulTools: [],
        failedTools: 1,
      },
      failures: { count: 0, names: [] },
      interrupted: [],
      collected: [{ name: 'read_file', ok: false, output: '' }],
    },
  ),
];

describe('ToolCallPairs：四处配对调用点输出不变（2026-11-08 审计 P2）', () => {
  for (const scenario of SCENARIOS) {
    test(scenario.name, () => {
      const pairs = ToolCallPairs.of(scenario.events);
      assert.deepEqual(
        pairs.calls().map((call) => call.callId),
        scenario.expected.callIds,
        '调用顺序（模型顺序）必须保持',
      );
      assert.deepEqual(
        pairs.calls().map((call) => call.name),
        scenario.expected.callNames,
        '调用名解析必须与旧实现一致',
      );
      assert.deepEqual(
        pairs.pairs().map((pair) => pair.result?.ok),
        scenario.expected.resultOks,
        '首条配对结果口径必须保持',
      );
      assert.deepEqual(
        pairs.pending().map((call) => call.callId),
        scenario.expected.pendingIds,
        '悬空调用必须与旧 pendingOf 一致',
      );
      assert.deepEqual(pairs.successfulNames(), scenario.expected.successfulNames);
      assert.deepEqual(pairs.failedNames(), scenario.expected.failedNames);
      assert.equal(pairs.failedCount(), scenario.expected.failedCount);
      assert.equal(pairs.nonSuccessCount(), scenario.expected.nonSuccessCount);
      assert.equal(pairs.namedCallCount(), scenario.expected.namedCallCount);
      assert.equal(pairs.duplicateResultCount(), scenario.expected.duplicateResultCount);
      assert.equal(
        pairs.hasSuccessfulTool(),
        scenario.expected.successfulNames.length > 0,
        'hasSuccessfulTool 必须与成功工具名同源',
      );

      assert.deepEqual(
        EvidenceLedger.summarize(scenario.events),
        scenario.expected.ledger,
        'EvidenceLedger 输出必须逐位不变',
      );
      assert.deepEqual(
        LongHorizonCoordinator.toolFailuresOf(scenario.events),
        scenario.expected.failures,
        'LongHorizonCoordinator 输出必须逐位不变',
      );
      assert.deepEqual(
        InterruptedToolCalls.pendingOf(scenario.events),
        scenario.expected.interrupted,
        'InterruptedToolCalls 输出必须逐位不变',
      );
      assert.deepEqual(
        collectedOf(scenario.events, scenario.stepCalls),
        scenario.expected.collected,
        'StepRunner.collectToolResults 输出必须逐位不变',
      );
    });
  }
});

test('ToolCallPairing.stageRollback：成功回滚丢弃前缀暂存，失败回滚保留配对', () => {
  const setup = () => {
    const log = new AppendOnlyEventLog();
    const recorder = new SessionRecorder(log, new SilentPort(), SESSION_ID);
    return { recorder, pairing: new ToolCallPairing(recorder) };
  };
  const ok = setup();
  const write = callOf('w1', 'write_file');
  const rollback = callOf('r1', 'rollback');
  ok.pairing.stageCall(write);
  ok.pairing.stageResult({ callId: write.id, ok: true, output: 'done' });
  ok.pairing.stageRollback(rollback.id, true, '已回滚');
  ok.pairing.flush(write, 'success');
  ok.pairing.flush(rollback, 'success');
  const okEvents = ok.recorder.allEvents();
  assert.equal(
    okEvents.some((event) => event.type === 'tool_call' && (event.payload as { callId?: string }).callId === write.id),
    false,
    '成功回滚后不得把回滚前的写入事件写回日志',
  );
  assert.equal(okEvents.filter((event) => event.type === 'rollback').length, 1);

  const failed = setup();
  failed.pairing.stageCall(write);
  failed.pairing.stageResult({ callId: write.id, ok: true, output: 'done' });
  failed.pairing.stageRollback(rollback.id, false, '无检查点');
  failed.pairing.flush(write, 'success');
  failed.pairing.flush(rollback, 'failure');
  const failedEvents = failed.recorder.allEvents();
  assert.equal(
    failedEvents.some((event) => event.type === 'tool_call' && (event.payload as { callId?: string }).callId === write.id),
    true,
    '失败回滚没有截断，普通配对必须保留',
  );
});
