/**
 * 覆盖补测：`adapters/tool/code/codeInterpreter.ts`（Worker 沙箱解释器）。
 *
 * `node:worker_threads` 换成 EventEmitter 假 Worker：不建线程、不执行代码；
 * 覆盖 done / log 预算 / call 桥接（成功/失败/抛错）/ error / 未发 done 退出 / 超时 /
 * 超时参数归一。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  workers: [] as unknown[],
}));

vi.mock('node:worker_threads', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    public readonly postMessage = vi.fn();
    public readonly terminate = vi.fn(() => Promise.resolve(0));

    public constructor() {
      super();
      state.workers.push(this);
    }
  }
  return { Worker: FakeWorker };
});

const { CodeInterpreter } = await import('../../../../src/kernel/adapters/tool/code/codeInterpreter.ts');
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';

interface FakeWorkerLike extends EventEmitter {
  readonly postMessage: ReturnType<typeof vi.fn>;
  readonly terminate: ReturnType<typeof vi.fn>;
}

const workerOf = (index = -1): FakeWorkerLike => {
  const worker = state.workers.at(index) as FakeWorkerLike;
  assert.ok(worker !== undefined);
  return worker;
};

const executeOk = (output: string) => (call: ToolCall): Promise<ToolResult> =>
  Promise.resolve({ callId: call.id, ok: true, output });

afterEach(() => {
  vi.useRealTimers();
});

test('done 消息 ⇒ 立即返回 ok/output/calls；Worker 被 terminate', async () => {
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('return 1', { execute: executeOk('x') });
  workerOf().emit('message', { kind: 'done', ok: true, output: '结果' });
  const result = await pending;
  assert.deepEqual(result, { ok: true, output: '结果', calls: 0 });
  assert.equal(workerOf().terminate.mock.calls.length >= 1, true);
});

test('log 消息累计并按宿主预算截断；未发 done 就 exit ⇒ 失败但保留日志', async () => {
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('console.log(...)', { execute: executeOk('x') });
  workerOf().emit('message', { kind: 'log', text: 'x'.repeat(CodeInterpreter.MAX_COLLECTED_LOG_CHARS + 100) });
  workerOf().emit('message', { kind: 'log', text: 'second' });
  workerOf().emit('message', { kind: 'done', ok: true, output: 'done-after-log' });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.output, 'done-after-log');

  state.workers = [];
  const second = interpreter.run('loop', { execute: executeOk('x') });
  workerOf().emit('message', { kind: 'log', text: 'first line' });
  workerOf().emit('exit', 1);
  const failed = await second;
  assert.equal(failed.ok, false);
  assert.equal(failed.output, 'first line');
});

test('call 桥接：成功回执带 output；失败回执带工具错误；args 缺省为空对象', async () => {
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const calls: ToolCall[] = [];
  const pending = interpreter.run('call(...)', {
    execute: (call) => {
      calls.push(call);
      if (call.name === 'ok_tool') return Promise.resolve({ callId: call.id, ok: true, output: 'tool-output' });
      if (call.name === 'silent_tool') return Promise.resolve({ callId: call.id, ok: true });
      if (call.name === 'no_error') return Promise.resolve({ callId: call.id, ok: false });
      return Promise.resolve({ callId: call.id, ok: false, error: '工具失败' });
    },
  });
  const worker = workerOf();
  worker.emit('message', { kind: 'call', seq: 1, name: 'ok_tool' });
  worker.emit('message', { kind: 'call', seq: 2, name: 'bad_tool', args: { a: 1 } });
  await vi.waitFor(() => {
    if (worker.postMessage.mock.calls.length < 2) throw new Error('waiting');
  });
  assert.deepEqual(calls[0], { id: 'code_1', name: 'ok_tool', arguments: {} });
  assert.deepEqual(calls[1], { id: 'code_2', name: 'bad_tool', arguments: { a: 1 } });
  assert.deepEqual(worker.postMessage.mock.calls[0]?.[0], {
    kind: 'result',
    seq: 1,
    ok: true,
    output: 'tool-output',
  });
  // 成功但没有 output ⇒ 回执 output 为空串。
  worker.emit('message', { kind: 'call', seq: 9, name: 'silent_tool', args: {} });
  await vi.waitFor(() => {
    if (worker.postMessage.mock.calls.length < 3) throw new Error('waiting');
  });
  assert.deepEqual(worker.postMessage.mock.calls[2]?.[0], {
    kind: 'result',
    seq: 9,
    ok: true,
    output: '',
  });
  assert.deepEqual(worker.postMessage.mock.calls[1]?.[0], {
    kind: 'result',
    seq: 2,
    ok: false,
    error: '工具 bad_tool 失败: 工具失败',
  });
  // 失败但没有 error 文案 ⇒ 兜底「未知错误」。
  worker.emit('message', { kind: 'call', seq: 3, name: 'no_error', args: {} });
  await vi.waitFor(() => {
    if (worker.postMessage.mock.calls.length < 4) throw new Error('waiting');
  });
  assert.deepEqual(worker.postMessage.mock.calls[3]?.[0], {
    kind: 'result',
    seq: 3,
    ok: false,
    error: '工具 no_error 失败: 未知错误',
  });
  worker.emit('message', { kind: 'done', ok: true, output: 'after' });
  const result = await pending;
  assert.equal(result.calls, 4);
  assert.equal(result.output, 'after');
});

test('call 桥接：execute 抛错 ⇒ 回执带归一错误，不中断解释器', async () => {
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('call(...)', {
    execute: () => Promise.reject(new Error('backend exploded')),
  });
  const worker = workerOf();
  worker.emit('message', { kind: 'call', seq: 7, name: 'x', args: {} });
  await vi.waitFor(() => {
    if (worker.postMessage.mock.calls.length < 1) throw new Error('waiting');
  });
  assert.deepEqual(worker.postMessage.mock.calls[0]?.[0], {
    kind: 'result',
    seq: 7,
    ok: false,
    error: '工具 x 失败: backend exploded',
  });
  worker.emit('message', { kind: 'done', ok: false, output: '程序失败' });
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.calls, 1);
});

test('Worker error 事件 ⇒ 失败并带「执行错误」前缀', async () => {
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('x', { execute: executeOk('x') });
  workerOf().emit('error', new Error('worker crashed'));
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.output, '执行错误: worker crashed');
});

test('超时：到期 terminate；随后 exit ⇒ 失败文案带生效上限与累积日志', async () => {
  vi.useFakeTimers();
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('while(true){}', { execute: executeOk('x'), timeoutMs: 50 });
  workerOf().emit('message', { kind: 'log', text: 'before timeout' });
  await vi.advanceTimersByTimeAsync(50);
  assert.equal(workerOf().terminate.mock.calls.length, 1);
  workerOf().emit('exit', 1);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.output, /before timeout/);
  assert.match(result.output, /执行超时：已强制终止（上限 50ms）/);
});

test('超时参数非法/缺省 ⇒ 回落默认 30s（不把 NaN 透给定时器）', async () => {
  for (const timeoutMs of [undefined, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
    vi.useFakeTimers();
    state.workers = [];
    const interpreter = new CodeInterpreter();
    const pending = interpreter.run('x', {
      execute: executeOk('x'),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    await vi.advanceTimersByTimeAsync(CodeInterpreter.DEFAULT_TIMEOUT_MS - 1);
    assert.equal(workerOf().terminate.mock.calls.length, 0, String(timeoutMs));
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(workerOf().terminate.mock.calls.length, 1, String(timeoutMs));
    workerOf().emit('exit', 0);
    await pending;
    vi.useRealTimers();
  }
});

test('显式小数超时向下取整', async () => {
  vi.useFakeTimers();
  state.workers = [];
  const interpreter = new CodeInterpreter();
  const pending = interpreter.run('x', { execute: executeOk('x'), timeoutMs: 10.9 });
  await vi.advanceTimersByTimeAsync(10);
  assert.equal(workerOf().terminate.mock.calls.length, 1);
  workerOf().emit('exit', 0);
  const result = await pending;
  assert.match(result.output, /上限 10ms/);
});
