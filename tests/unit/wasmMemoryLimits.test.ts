/**
 * wasm 内存声明解析判据（`WasmMemoryLimits`，L0 → L1，2026-11-08）。
 *
 * 该解析器是「wasm 内存硬上限」的**实例化前置**：V8 堆限制管不到 wasm 线性内存，
 * 只有先读模块自己的 memory 段，才知道它想长多大。本套用例用手写 wasm 字节钉住：
 *  1. 有 max / 无 max（无 max 必须如实报 `undefined`，调用方据此拒绝）；
 *  2. max < min 判非法；截断/魔数不符给可读原因；
 *  3. 无 memory 段是合法模块（纯计算），返回空表而不是报错。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WASM_PAGE_BYTES, WasmMemoryLimits } from '../../src/kernel/adapters/isolation/wasmMemoryLimits.ts';

/** wasm 头（`\0asm` + version 1）。 */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/** 造一个只有 memory 段的模块。 */
const withMemory = (payload: readonly number[]): Uint8Array =>
  Uint8Array.from([...HEADER, 0x05, payload.length, ...payload]);

test('有上限声明：min/max 如实读出', () => {
  const scan = WasmMemoryLimits.scan(withMemory([0x01, 0x01, 0x01, 0x02]));
  assert.deepEqual(scan, { ok: true, memories: [{ minPages: 1, maxPages: 2 }] });
});

test('无上限声明：maxPages 为 undefined（调用方必须按不可信处理）', () => {
  const scan = WasmMemoryLimits.scan(withMemory([0x01, 0x00, 0x01]));
  assert.deepEqual(scan, { ok: true, memories: [{ minPages: 1, maxPages: undefined }] });
});

test('max < min：判非法并点名', () => {
  const scan = WasmMemoryLimits.scan(withMemory([0x01, 0x01, 0x02, 0x01]));
  assert.equal(scan.ok, false);
  assert.match(scan.ok ? '' : scan.reason, /max\(1\) < min\(2\)|max.*min/u);
});

test('畸形模块：魔数不符 / 过短 / 段长度越界都给可读原因', () => {
  const badMagic = WasmMemoryLimits.scan(Uint8Array.from([0x01, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
  assert.equal(badMagic.ok, false);
  assert.match(badMagic.ok ? '' : badMagic.reason, /魔数/u);

  const tooShort = WasmMemoryLimits.scan(Uint8Array.from([0x00, 0x61]));
  assert.equal(tooShort.ok, false);

  const truncated = WasmMemoryLimits.scan(Uint8Array.from([...HEADER, 0x05, 0x20, 0x01]));
  assert.equal(truncated.ok, false);
  assert.match(truncated.ok ? '' : truncated.reason, /截断|越界/u);
});

test('无 memory 段：合法（纯计算模块），返回空表', () => {
  const scan = WasmMemoryLimits.scan(Uint8Array.from(HEADER));
  assert.deepEqual(scan, { ok: true, memories: [] });
});

test('页大小常量：64 KiB（规范固定值）', () => {
  assert.equal(WASM_PAGE_BYTES, 65_536);
});
