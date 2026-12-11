/**
 * 内置 wasm 执行器判据（`BuiltinWasmRunner`，L0 → L1，2026-11-08）。
 *
 * 该执行器是 `wasm` 隔离档的默认后端。本套用例钉住**执行前的全部门禁**（不依赖 worker 环境）
 * 与一条真实执行路径：
 *  1. 只接受 `wasm-module` 载荷；无预算（fuel）不执行（不做无预算执行）；
 *  2. 模块字节 / 入参 / 线性内存声明（无 max、超 max）全部 fail-closed 且原因可读；
 *  3. 真实执行一个导出 `process` 返回 42 的模块 ⇒ `ok:true` 且值是 `42`；
 *  4. 未导出入口 / 非函数入口 ⇒ 结构化拒绝（不是静默成功）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BuiltinWasmRunner, DEFAULT_MAX_MODULE_BYTES } from '../../src/kernel/adapters/isolation/builtinWasmRunner.ts';
import type { CapabilityRecord } from '../../src/contracts/ports/capability.ts';
import type { IsolationPayload } from '../../src/contracts/ports/runtime/isolation/isolationPayload.ts';
import type { IsolationRequest } from '../../src/contracts/ports/runtime/isolation/isolationRequest.ts';

/** 执行器不读 asset（只读 payload），用最小占位。 */
const ASSET = { asset: {}, schemaKind: 'wasm-skill' } as unknown as CapabilityRecord;

/** 最小 wasm 头。 */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/** 带内存声明的模块（payload = count, flags, min[, max]）。 */
const memoryModule = (payload: readonly number[]): Uint8Array =>
  Uint8Array.from([...HEADER, 0x05, payload.length, ...payload]);

/** 导出 `process(): i32 = 42` 的最小可执行模块（无内存、无 import）。 */
const EXECUTABLE = Uint8Array.from([
  ...HEADER,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, // type: () -> i32
  0x03, 0x02, 0x01, 0x00, // function: 类型 0
  0x07, 0x0b, 0x01, 0x07, 0x70, 0x72, 0x6f, 0x63, 0x65, 0x73, 0x73, 0x00, 0x00, // export "process" fn0
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b, // code: i32.const 42; end
]);

/** 构造一次请求。 */
const request = (
  payload: Partial<Extract<IsolationPayload<unknown>, { kind: 'wasm-module' }>>,
): IsolationRequest<unknown> => ({
  asset: ASSET,
  payload: { kind: 'wasm-module', bytes: EXECUTABLE, fuel: 1000, ...payload },
});

test('只接受 wasm-module 载荷（其它档一律拒）', async () => {
  const runner = new BuiltinWasmRunner();
  const result = await runner.run({
    asset: ASSET,
    payload: { kind: 'js-source', code: '1 + 1' },
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.denied.code, 'payload-unsupported');
});

test('无预算不执行（fuel 缺省 / 0 / 负数）', async () => {
  const runner = new BuiltinWasmRunner();
  for (const fuel of [undefined, 0, -1]) {
    const result = await runner.run(request({ fuel }));
    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.denied.reason, /预算/u);
  }
});

test('模块字节上限 / 入参上限：超限即拒且点名上限', async () => {
  const smallModule = new BuiltinWasmRunner({ maxModuleBytes: 8 });
  const oversized = await smallModule.run(request({ bytes: Uint8Array.from([...HEADER, 0x00]) }));
  assert.equal(oversized.ok, false);
  assert.match(oversized.ok ? '' : oversized.denied.reason, /模块字节超限/u);

  const smallInput = new BuiltinWasmRunner({ maxInputBytes: 4 });
  const inputTooBig = await smallInput.run(request({ input: '12345' }));
  assert.equal(inputTooBig.ok, false);
  assert.match(inputTooBig.ok ? '' : inputTooBig.denied.reason, /入参超限/u);
});

test('线性内存：无 max 拒绝；声明超限拒绝；非法声明拒绝', async () => {
  const runner = new BuiltinWasmRunner({ maxMemoryMb: 1 });
  const unbounded = await runner.run(request({ bytes: memoryModule([0x01, 0x00, 0x01]) }));
  assert.equal(unbounded.ok, false);
  assert.match(unbounded.ok ? '' : unbounded.denied.reason, /无上限/u);

  // 2 页 = 128 KiB > 1 MiB? 不超；用 32 页 = 2 MiB > 1 MiB。
  const tooMuch = await runner.run(request({ bytes: memoryModule([0x01, 0x01, 0x01, 0x20]) }));
  assert.equal(tooMuch.ok, false);
  assert.match(tooMuch.ok ? '' : tooMuch.denied.reason, /内存超限/u);

  const malformed = await runner.run(request({ bytes: memoryModule([0x01, 0x01, 0x02, 0x01]) }));
  assert.equal(malformed.ok, false);
  assert.match(malformed.ok ? '' : malformed.denied.reason, /内存声明不可解析/u);
});

test('真实执行：导出 process 返回 42 ⇒ ok:true 且值为 42', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const result = await runner.run(request({}));
  assert.equal(result.ok, true, result.ok ? '' : result.denied.reason);
  assert.equal(result.ok ? result.value : undefined, '42');
});

test('入口缺失：显式点名而不是静默成功', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const result = await runner.run(request({ entry: 'missing' }));
  assert.equal(result.ok, false);
  assert.match(result.ok ? '' : result.denied.reason, /入口|entry|missing/u);
});

test('缺省模块上限常量 = 16 MiB（与 wasm-skill 资产层同值）', () => {
  assert.equal(DEFAULT_MAX_MODULE_BYTES, 16 * 1024 * 1024);
});
