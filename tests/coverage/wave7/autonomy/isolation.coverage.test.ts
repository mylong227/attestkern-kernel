/**
 * wave7 补测 · 内置 wasm 执行器的 worker 结算路径。
 *
 * 真执行路径已由 `tests/unit/builtinWasmRunner.test.ts` 覆盖；本文件把
 * `node:worker_threads.Worker` 换成事件桩，钉住**只在异常/竞态下出现**的结算分支：
 * worker 崩溃（error）、未回传结果即退出（exit）、回传后多余事件被守卫、
 * 时间预算到点 terminate；同时覆盖「有/无 C-ABI 入参」两条装配分支。
 *
 * 不启动真实线程、不执行不可信代码。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test, vi } from 'vitest';

const workerState = vi.hoisted(() => ({
  last: undefined as (EventEmitter & { terminate: () => Promise<number> }) | undefined,
  terminated: 0,
}));

vi.mock('node:worker_threads', () => ({
  Worker: class extends EventEmitter {
    public constructor() {
      super();
      workerState.last = this;
    }

    public terminate(): Promise<number> {
      workerState.terminated += 1;
      return Promise.resolve(0);
    }
  },
}));

import { BuiltinWasmRunner } from '../../../../src/kernel/adapters/isolation/builtinWasmRunner.ts';
import { IsolationLadder } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';
import type { CapabilityRecord } from '../../../../src/contracts/ports/capability.ts';
import type { IsolationPayload } from '../../../../src/contracts/ports/runtime/isolation/isolationPayload.ts';
import type { IsolationRequest } from '../../../../src/contracts/ports/runtime/isolation/isolationRequest.ts';

const ASSET = { asset: {}, schemaKind: 'wasm-skill' } as unknown as CapabilityRecord;

test('VM 工作线程异常、提前退出与失联均只结算一次，迟到消息不能覆盖拒绝结果', async () => {
  const asset: CapabilityRecord = {
    ...ASSET, governance: { isolation: 'vm', state: 'active', trustTier: 'evolved', ledgerSeq: undefined },
  };
  vi.useFakeTimers();
  try {
    const ladder = new IsolationLadder();
    for (const failure of ['error', 'exit', 'timeout', 'message']) {
      const before = workerState.terminated;
      const pending = ladder.run({ asset, payload: { kind: 'js-source', code: '42' }, timeoutMs: 0 });
      const worker = workerState.last;
      assert.ok(worker);
      if (failure === 'timeout') vi.runAllTimers();
      else if (failure === 'message') worker.emit('message', { kind: 'error', reason: 'timed out' });
      else if (failure === 'exit') worker.emit('exit', 1);
      else worker.emit('error', new Error('worker failed'));
      worker.emit('message', { kind: 'ok', value: 42 });
      const result = await pending;
      assert.equal(result.ok, false);
      assert.equal(result.denied.code, failure === 'timeout' || failure === 'message' ? 'timeout' : 'trap');
      assert.equal(workerState.terminated, before + 1);
    }
  } finally {
    vi.useRealTimers();
  }
});

/** 最小 wasm 头 + 导出 `process(): i32 = 42` 的模块。 */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const EXECUTABLE = Uint8Array.from([
  ...HEADER,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x0b, 0x01, 0x07, 0x70, 0x72, 0x6f, 0x63, 0x65, 0x73, 0x73, 0x00, 0x00,
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
]);

const requestOf = (
  payload: Partial<Extract<IsolationPayload<unknown>, { kind: 'wasm-module' }>> = {},
  timeoutMs?: number,
): IsolationRequest<unknown> => ({
  asset: ASSET,
  payload: { kind: 'wasm-module', bytes: EXECUTABLE, fuel: 100, ...payload },
  ...(timeoutMs === undefined ? {} : { timeoutMs }),
});

test('BuiltinWasmRunner：worker 回传 ok 后 exit 被守卫吞掉（不二次结算）', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const pending = runner.run(requestOf({ input: 'hi' }));
  const worker = workerState.last;
  assert.ok(worker !== undefined);
  worker.emit('message', { kind: 'ok', value: '42' });
  worker.emit('error', new Error('late failure'));
  worker.emit('exit', 0);
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(result.ok ? result.value : undefined, '42');
});

test('BuiltinWasmRunner：worker 崩溃 ⇒ trap 拒绝；随后 exit 不覆盖结论', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const pending = runner.run(requestOf());
  const worker = workerState.last;
  assert.ok(worker !== undefined);
  worker.emit('error', new Error('OOM'));
  worker.emit('exit', 1);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.denied.reason, /执行线程异常/u);
});

test('BuiltinWasmRunner：worker 未回传结果即退出（含 0）⇒ trap，绝不悬死', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const pending = runner.run(requestOf());
  const worker = workerState.last;
  assert.ok(worker !== undefined);
  worker.emit('exit', 0);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.denied.code, 'trap');
  assert.match(result.ok ? '' : result.denied.reason, /未回传结果即退出/u);
});

test('BuiltinWasmRunner：时间预算到点 terminate 并按 timeout 拒绝', async () => {
  workerState.terminated = 0;
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const pending = runner.run(requestOf({}, 1));
  const worker = workerState.last;
  assert.ok(worker !== undefined);
  const result = await pending;
  worker.emit('message', { kind: 'ok', value: 'late' });
  worker.emit('exit', 0);
  assert.equal(await pending, result);
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.denied.code, 'timeout');
  assert.equal(workerState.terminated, 1);
});
