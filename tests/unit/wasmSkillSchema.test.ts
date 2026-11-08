/**
 * `wasm-skill` 资产类型判据（`WasmSkillSchema`，L0 → L1，2026-11-08）。
 *
 * 该类型是「进化产物能装成 wasm 技能包」的载体：结构校验必须严格（装了跑不了的资产
 * 代价远高于当场拒绝），默认档位必须是 `evolved` + `wasm`，且模块字节上限与执行期同值。
 * 本套用例钉住：结构字段、base64/魔数、entry/input/fuel 约束、默认档位、度量合同、常量一致。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DEFAULT_MAX_MODULE_BYTES } from '../../src/kernel/adapters/isolation/builtinWasmRunner.ts';
import {
  MAX_WASM_SKILL_MODULE_BYTES,
  WasmSkillSchema,
} from '../../src/kernel/capability/schemas/wasmSkillSchema.ts';
import type { EvalContext } from '../../src/contracts/ports/capability.ts';

/** 最小 wasm 模块（header 即可通过魔数校验）。 */
const WASM_BASE64 = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).toString('base64');

/** 一份最小合法资产。 */
const asset = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  name: 'demo-skill',
  description: 'demo',
  moduleBase64: WASM_BASE64,
  ...overrides,
});

test('默认档位与台账语义：evolved + wasm + promotion/full', () => {
  const schema = new WasmSkillSchema();
  assert.equal(schema.kind, 'wasm-skill');
  assert.equal(schema.version, 1);
  assert.equal(schema.defaultTrustTier, 'evolved');
  assert.equal(schema.defaultIsolation, 'wasm');
  assert.deepEqual(schema.ledgerSemantics, { chain: 'promotion', snapshot: 'registry-full' });
});

test('结构校验：合法资产通过，缺字段 / 空字段逐个点名', () => {
  const schema = new WasmSkillSchema();
  assert.deepEqual(schema.validate(asset()), { ok: true });
  for (const field of ['name', 'description', 'moduleBase64']) {
    const result = schema.validate(asset({ [field]: '' }));
    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.reason, new RegExp(field, 'u'));
  }
  assert.equal(schema.validate(null).ok, false);
  assert.equal(schema.validate('x').ok, false);
});

test('模块字节：非 base64 / 非 wasm 魔数 / 超上限都拒', () => {
  const schema = new WasmSkillSchema();
  const plain = schema.validate(asset({ moduleBase64: Buffer.from('not wasm').toString('base64') }));
  assert.equal(plain.ok, false);
  assert.match(plain.ok ? '' : plain.reason, /魔数/u);

  const oversized = schema.validate(
    asset({
      // 头 + 超上限填充（只验证长度判定，不要求内容可执行）。
      moduleBase64: Buffer.concat([
        Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
        Buffer.alloc(MAX_WASM_SKILL_MODULE_BYTES + 1 - 8, 0),
      ]).toString('base64'),
    }),
  );
  assert.equal(oversized.ok, false);
  assert.match(oversized.ok ? '' : oversized.reason, /超限/u);
});

test('可选字段：entry 非空、input 字符串、fuel 正数', () => {
  const schema = new WasmSkillSchema();
  assert.equal(schema.validate(asset({ entry: '' })).ok, false);
  assert.equal(schema.validate(asset({ entry: 'process' })).ok, true);
  assert.equal(schema.validate(asset({ input: 1 })).ok, false);
  assert.equal(schema.validate(asset({ input: '{}' })).ok, true);
  assert.equal(schema.validate(asset({ fuel: 0 })).ok, false);
  assert.equal(schema.validate(asset({ fuel: -1 })).ok, false);
  assert.equal(schema.validate(asset({ fuel: 1000 })).ok, true);
});

test('度量合同：结构 0.5、声明入口 +0.25、声明预算 +0.25；非法为 0', () => {
  const schema = new WasmSkillSchema();
  const contract = schema.evalContract({} as EvalContext);
  assert.equal(contract(asset()), 0.5);
  assert.equal(contract(asset({ entry: 'process' })), 0.75);
  assert.equal(contract(asset({ entry: 'process', fuel: 1000 })), 1);
  assert.equal(contract({ nope: true }), 0);
});

test('模块字节上限与执行期同值（单一真源，防两处漂移）', () => {
  assert.equal(MAX_WASM_SKILL_MODULE_BYTES, DEFAULT_MAX_MODULE_BYTES);
});
