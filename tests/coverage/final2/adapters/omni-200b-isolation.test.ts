/**
 * cov-200b / isolation 残余缺口：内置 wasm 阶梯的空字节拒绝、内存声明截断的两条解析失败。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CapabilityRecord } from '../../../../src/contracts/ports/capability/capabilityRecord.ts';
import type { IsolationLevel } from '../../../../src/contracts/ports/capability/isolationLevel.ts';
import { IsolationLadderFactory } from '../../../../src/kernel/adapters/isolation/isolationLadderFactory.ts';
import { WasmMemoryLimits } from '../../../../src/kernel/adapters/isolation/wasmMemoryLimits.ts';

const assetAt = (isolation: IsolationLevel): CapabilityRecord =>
  ({
    asset: { name: 'probe' },
    schemaKind: 'skill',
    lineage: { parents: [], operator: 'test', bornAt: '2026-10-04T00:00:00.000Z' },
    fitness: undefined,
    governance: { trustTier: 'evolved', isolation, state: 'active', ledgerSeq: undefined },
  }) as unknown as CapabilityRecord;

/** wasm 头：魔数 + 版本 1。 */
const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

test('IsolationLadderFactory.builtin：wasm 档接入内置执行器，空模块字节被 fail-closed 拒绝', async () => {
  const ladder = IsolationLadderFactory.builtin();
  const result = await ladder.run({
    asset: assetAt('wasm'),
    level: 'wasm',
    payload: { kind: 'wasm-module', bytes: new Uint8Array(0), fuel: 1_000_000 },
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.denied?.code, 'payload-unsupported');
});

test('WasmMemoryLimits：memory 段缺 limits 声明 / 缺 min 记录时给出可读拒因', () => {
  // memory 段（id=5）payload 为空 ⇒ 段内 count 的 LEB128 读取即失败。
  const emptyPayload = Uint8Array.from([...WASM_HEADER, 0x05, 0x00]);
  const countFailure = WasmMemoryLimits.scan(emptyPayload);
  assert.equal(countFailure.ok, false);
  assert.match(countFailure.ok === false ? countFailure.reason : '', /截断|LEB128|过短/u);

  // count=1、flags=0x00 之后 payload 结束 ⇒ min 的 LEB128 读取失败。
  const truncatedMin = Uint8Array.from([...WASM_HEADER, 0x05, 0x02, 0x01, 0x00]);
  const minFailure = WasmMemoryLimits.scan(truncatedMin);
  assert.equal(minFailure.ok, false);
  assert.match(minFailure.ok === false ? minFailure.reason : '', /LEB128|截断/u);

  // 合法的最小 memory 段：count=1、flags=0x01（有 max）、min=1、max=2。
  const valid = WasmMemoryLimits.scan(
    new Uint8Array([...WASM_HEADER, 0x05, 0x04, 0x01, 0x01, 0x01, 0x02]),
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.ok === true && valid.memories[0]?.maxPages, 2);
});
