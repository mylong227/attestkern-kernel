/**
 * 取消判定唯一实现（2026-11-08 审计 P2）。
 *
 * 背景：`ToolScheduler.isCancellation`（私有）与 `ToolExecutionGuard.isCancellation`（公开）
 * 曾逐字手写同一判定（`instanceof CancelledError || name === 'CancelledError'`）。
 * 现统一收敛到 `CancelledError.is`，本文件钉住两件事：
 *  - 判定口径本身（含跨包同形错误、AbortError、普通 Error、原始值）；
 *  - 两个调用点的行为不变——取消穿透调度器/护栏、普通异常仍转成失败结果。
 * `ToolExecutionGuard.isCancellation` 的公开签名保留（`StepToolExecutor` 三处调用点零改动）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import { ToolExecutionGuard } from '../../src/kernel/core/loop/toolExecutionGuard.ts';
import { ToolScheduler } from '../../src/kernel/core/loop/toolScheduler.ts';

/** 最小工具调用。 */
const callOf = (id: string, name: string): ToolCall => ({ id, name, arguments: {} });

/** 最小工具上下文（护栏只在取消竞速时读 `signal`）。 */
const CONTEXT: ToolContext = { sessionId: 'sess-cancel-dedupe', workspaceRoot: '.' };

/** 每次执行都抛指定错误的工具端口（记录执行次数，用于断言「取消不重试」）。 */
class ThrowingTools implements ToolPort {
  public readonly name = 'throwing';
  public calls = 0;

  /**
   * @param error 每次执行要抛出的错误。
   */
  public constructor(private readonly error: unknown) {}

  /**
   * @returns 空工具表。
   */
  public list(): readonly [] {
    return [];
  }

  /**
   * @returns 永不返回（恒抛）。
   */
  public async execute(): Promise<ToolResult> {
    this.calls += 1;
    throw this.error;
  }
}

/** 表驱动：每个值 + 期望的取消判定。 */
const CASES: readonly { readonly name: string; readonly value: unknown; readonly expected: boolean }[] = [
  { name: 'CancelledError(user)', value: new CancelledError('user'), expected: true },
  { name: 'CancelledError(timeout)', value: new CancelledError('timeout'), expected: true },
  { name: 'CancelledError(custom)', value: new CancelledError({ custom: 'nested' }), expected: true },
  // 跨包/跨 realm：instanceof 失效但 name 相同，取消语义必须保住。
  { name: '同形对象 { name: CancelledError }', value: { name: 'CancelledError' }, expected: true },
  { name: 'AbortError', value: Object.assign(new Error('aborted'), { name: 'AbortError' }), expected: false },
  { name: '普通 Error', value: new Error('boom'), expected: false },
  { name: '其它具名错误', value: Object.assign(new Error('x'), { name: 'TimeoutError' }), expected: false },
  { name: 'undefined', value: undefined, expected: false },
  { name: 'null', value: null, expected: false },
  { name: '原始字符串', value: 'CancelledError', expected: false },
  { name: '原始数字', value: 42, expected: false },
];

test('CancelledError.is：唯一判定口径（跨包 name 兜底、非对象安全 false）', () => {
  for (const testCase of CASES) {
    assert.equal(
      CancelledError.is(testCase.value),
      testCase.expected,
      `CancelledError.is(${testCase.name})`,
    );
  }
});

test('ToolExecutionGuard.isCancellation：公开签名保留、委托同一实现', () => {
  for (const testCase of CASES) {
    assert.equal(
      ToolExecutionGuard.isCancellation(testCase.value),
      testCase.expected,
      `ToolExecutionGuard.isCancellation(${testCase.name})`,
    );
  }
});

test('ToolScheduler：取消异常穿透调度器（不被转成失败结果）', async () => {
  const scheduler = new ToolScheduler();
  const cancellation = new CancelledError('user');
  await assert.rejects(
    scheduler.run([callOf('c1', 'read_file')], async () => {
      throw cancellation;
    }),
    (error: unknown) => error === cancellation,
    '取消必须原样上抛（否则回合会继续跑）',
  );
});

test('ToolScheduler：跨包同形取消异常同样穿透（name 兜底路径）', async () => {
  const scheduler = new ToolScheduler();
  const foreign = Object.assign(new Error('cancelled elsewhere'), { name: 'CancelledError' });
  await assert.rejects(
    scheduler.run([callOf('c1', 'read_file')], async () => {
      throw foreign;
    }),
    (error: unknown) => error === foreign,
  );
});

test('ToolScheduler：普通异常仍转成 failed ToolResult（不连累同批）', async () => {
  const scheduler = new ToolScheduler();
  const results = await scheduler.run([callOf('c1', 'read_file')], async () => {
    throw new Error('boom');
  });
  assert.equal(results.length, 1);
  assert.equal(results[0]?.result.ok, false);
  assert.equal(results[0]?.result.callId, 'c1');
  assert.match(String(results[0]?.result.error), /boom/);
});

test('ToolExecutionGuard：取消异常不重试、原样上抛（只读工具只执行一次）', async () => {
  const cancellation = new CancelledError('shutdown');
  const tools = new ThrowingTools(cancellation);
  const guard = new ToolExecutionGuard(tools, 0);
  await assert.rejects(
    guard.execute(callOf('c1', 'read_file'), CONTEXT),
    (error: unknown) => error === cancellation,
  );
  assert.equal(tools.calls, 1, '取消不得触发只读工具的重试');
});

test('ToolExecutionGuard：普通异常（非瞬态）原样上抛一次', async () => {
  const failure = new Error('boom');
  const tools = new ThrowingTools(failure);
  const guard = new ToolExecutionGuard(tools, 0);
  await assert.rejects(
    guard.execute(callOf('c1', 'read_file'), CONTEXT),
    (error: unknown) => error === failure,
  );
  assert.equal(tools.calls, 1);
});
