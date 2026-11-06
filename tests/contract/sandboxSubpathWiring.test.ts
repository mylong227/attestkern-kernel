/**
 * 契约测试：沙箱子路径的隔离阶梯接线（M9 接线审计）。
 *
 * `IsolationLadder` 是 `IsolationPort` 的实现、有 16 条单元判据，但 2026-11-06
 * 的接线审计发现它**零入边**——`docs/API.md` 的 sandbox 行却把它的测试当成该子路径的
 * 用例位置（声明与接线不一致）。本文件只经 `@omniharness/kernel/sandbox` 导入，
 * 钉死「可发现、可构造、可执行」。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CapabilityRecord } from '../../src/contracts/ports/capability.ts';
import { BuiltinWasmRunner, IsolationLadder } from '../../src/sandbox.ts';

/** 造一条声明 in-process 档的资产记录。 */
const assetAtInProcess = (): CapabilityRecord => {
  return {
    asset: { name: 'wiring-probe' },
    schemaKind: 'skill',
    lineage: { parents: [], operator: 'm9', bornAt: '2026-11-06T00:00:00.000Z' },
    fitness: undefined,
    governance: {
      trustTier: 'evolved',
      isolation: 'in-process',
      state: 'active',
      ledgerSeq: undefined,
    },
  };
}

test('m9-wiring-sandbox-ladder：隔离阶梯经公开子路径可构造并执行', async () => {
  const ladder = new IsolationLadder();
  assert.equal(ladder.available('in-process'), true);
  assert.equal(ladder.available('os-sandbox'), false, '未注入执行器不得假装该档可用');
  const result = await ladder.run<number>({
    asset: assetAtInProcess(),
    payload: { kind: 'closure', run: () => 42 },
  });
  assert.deepEqual(result, { ok: true, value: 42, level: 'in-process' });

  // 内置 wasm 执行器同批导出（阶梯文档承诺「本仓内置实现」）：
  // 注入后 wasm 档变为可达；无预算/空模块仍 fail-closed 拒绝（不启动 worker）。
  const runner = new BuiltinWasmRunner();
  const withWasm = new IsolationLadder({ wasmRunner: (request) => runner.run(request) });
  assert.equal(withWasm.available('wasm'), true, '注入内置执行器后 wasm 档应可达');
  const denied = await runner.run({
    asset: { ...assetAtInProcess(), governance: { ...assetAtInProcess().governance, isolation: 'wasm' } },
    payload: { kind: 'wasm-module', bytes: new Uint8Array(0), fuel: 1 },
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'payload-unsupported');
    assert.match(denied.denied.reason, /字节为空/);
  }
});
