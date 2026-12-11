/**
 * 覆盖补测：`adapters/isolation/isolationLadder.ts`（信任-隔离阶梯）。
 *
 * 逐档判真伪：in-process 逐位等价与抛错归 trap；vm 受限上下文 / 动态 import / 未自求值 /
 * thenable / 超时 / 触达宿主 / 普通异常；os-sandbox 与 wasm 的注入成功与异常兜底；
 * 只可收紧（allowDowngrade）与未知档位不可达。
 *
 * 已知**不可达**（`run()` 的准入判定先于执行，故这些防御分支永远到不了）：
 * - `runInVm` 的 `payload.kind !== 'js-source'`；
 * - `runInWasm` / `runInOsSandbox` 的「执行器未注入」分支（`admit` 先返回 level-unavailable）；
 * - `execute` 末尾的未知档位兜底（`admit` 先按 available() 拒绝）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { IsolationLadder } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';
import type { CapabilityRecord, IsolationLevel } from '../../../../src/contracts/ports/capability.ts';
import type { IsolationRequest } from '../../../../src/contracts/ports/runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../../../src/contracts/ports/runtime/isolation/isolationResult.ts';
import type { WasmRunner } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';

const assetAt = (isolation: IsolationLevel): CapabilityRecord => ({
  asset: { name: 'probe' },
  schemaKind: 'skill',
  lineage: { parents: [], operator: 'test', bornAt: '2026-10-04T00:00:00.000Z' },
  fitness: undefined,
  governance: { trustTier: 'evolved', isolation, state: 'active', ledgerSeq: undefined },
});


const source = (code: string, filename?: string): {
  readonly kind: 'js-source';
  readonly code: string;
  readonly filename?: string | undefined;
} => (filename === undefined ? { kind: 'js-source', code } : { kind: 'js-source', code, filename });

test('available：in-process/vm 恒可达；os/wasm 取决于注入；未知档位 false', () => {
  const bare = new IsolationLadder();
  assert.equal(bare.available('in-process'), true);
  assert.equal(bare.available('vm'), true);
  assert.equal(bare.available('os-sandbox'), false);
  assert.equal(bare.available('wasm'), false);
  assert.equal(bare.available('bogus' as IsolationLevel), false);

  const injected = new IsolationLadder({
    osRunner: async () => 'os',
    wasmRunner: (async () => ({ ok: true, value: 'wasm', level: 'wasm' })) as unknown as WasmRunner,
  });
  assert.equal(injected.available('os-sandbox'), true);
  assert.equal(injected.available('wasm'), true);
});

test('in-process：同步/异步闭包逐位等价；抛错归 trap（不向调用方抛）', async () => {
  const ladder = new IsolationLadder();
  const direct = { doubled: 42, tag: 'ok' };
  const sync = await ladder.run({
    asset: assetAt('in-process'),
    payload: { kind: 'closure', run: () => direct },
  });
  assert.deepEqual(sync, { ok: true, value: direct, level: 'in-process' });

  const async = await ladder.run({
    asset: assetAt('in-process'),
    payload: { kind: 'closure', run: async () => 'async-ok' },
  });
  assert.deepEqual(async, { ok: true, value: 'async-ok', level: 'in-process' });

  const trapped = await ladder.run({
    asset: assetAt('in-process'),
    payload: {
      kind: 'closure',
      run: () => {
        throw new Error('closure boom');
      },
    },
  });
  assert.equal(trapped.ok, false);
  if (!trapped.ok) {
    assert.equal(trapped.denied.code, 'trap');
    assert.equal(trapped.denied.level, 'in-process');
    assert.match(trapped.denied.reason, /in-process 档载荷抛错：closure boom/);
  }
});

test('vm：受限上下文 + 自求值回传；未给 filename 用默认名', async () => {
  const ladder = new IsolationLadder();
  const named = await ladder.run<string>({
    asset: assetAt('vm'),
    payload: source(
      '(() => JSON.stringify([typeof require, typeof process, typeof module, 6 * 7].map(String)))()',
      'probe.js',
    ),
  });
  assert.equal(named.ok, true);
  if (named.ok) {
    assert.deepEqual(JSON.parse(named.value), ['undefined', 'undefined', 'undefined', '42']);
  }

  const unnamed = await ladder.run<number>({
    asset: assetAt('vm'),
    payload: source('(() => 1 + 1)()'),
  });
  assert.deepEqual(unnamed, { ok: true, value: 2, level: 'vm' });
});

test('vm：动态 import（含注释混淆）⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  for (const code of [
    "(() => import('node:fs'))()",
    "(() => import/*x*/('node:fs'))()",
    "(() => import // x\n('node:fs'))()",
  ]) {
    const result = await ladder.run({ asset: assetAt('vm'), payload: source(code, 'imp.js') });
    assert.equal(result.ok, false, code);
    if (!result.ok) {
      assert.equal(result.denied.code, 'payload-unsupported');
      assert.match(result.denied.reason, /禁止动态 import/);
    }
  }
});

test('vm：返回函数（未自求值）⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  const result = await ladder.run({
    asset: assetAt('vm'),
    payload: source('() => "never-run"', 'lazy.js'),
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.denied.code, 'payload-unsupported');
    assert.match(result.denied.reason, /必须自求值/);
  }
});

test('vm：返回 Promise / 自定义 thenable ⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  for (const code of ['(() => Promise.resolve(1))()', '(() => ({ then: () => 1 }))()']) {
    const result = await ladder.run({ asset: assetAt('vm'), payload: source(code, 'p.js') });
    assert.equal(result.ok, false, code);
    if (!result.ok) {
      assert.equal(result.denied.code, 'payload-unsupported');
      assert.match(result.denied.reason, /Promise\/thenable/);
    }
  }

  // 非 thenable 的普通对象照常作为结果（不误伤）。
  const plain = await ladder.run<{ readonly a: number }>({
    asset: assetAt('vm'),
    payload: source('(() => ({ a: 1 }))()', 'obj.js'),
  });
  assert.equal(plain.ok, true);
  if (plain.ok) assert.equal(plain.value.a, 1);
});

test('vm：同步死循环 ⇒ timeout（V8 中止，reason 可读）', async () => {
  const ladder = new IsolationLadder();
  const result = await ladder.run({
    asset: assetAt('vm'),
    payload: source('(() => { while (true) {} })()', 'spin.js'),
    timeoutMs: 50,
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.denied.code, 'timeout');
    assert.equal(result.denied.level, 'vm');
    assert.match(result.denied.reason, /执行超时/);
  }
});

test('vm：触达宿主（require）⇒ escape；普通异常 ⇒ trap', async () => {
  const ladder = new IsolationLadder();
  const escape = await ladder.run({
    asset: assetAt('vm'),
    payload: source('(() => require("node:fs"))()', 'escape.js'),
  });
  assert.equal(escape.ok, false);
  if (!escape.ok) {
    assert.equal(escape.denied.code, 'escape');
    assert.match(escape.denied.reason, /试图触达宿主能力/);
  }

  const trapped = await ladder.run({
    asset: assetAt('vm'),
    payload: source('(() => { throw new Error("boom"); })()', 'trap.js'),
  });
  assert.equal(trapped.ok, false);
  if (!trapped.ok) {
    assert.equal(trapped.denied.code, 'trap');
    assert.match(trapped.denied.reason, /vm 档执行异常：boom/);
  }
});

test('wasm：注入执行器后透传结果；执行器抛错 ⇒ trap', async () => {
  const calls: IsolationRequest<unknown>[] = [];
  const ladder = new IsolationLadder({
    wasmRunner: (async (incoming: IsolationRequest<unknown>) => {
      calls.push(incoming);
      return { ok: true, value: 'wasm-ran', level: 'wasm' };
    }) as unknown as WasmRunner,
  });
  const result = await ladder.run<string>({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]), fuel: 10 },
  });
  assert.deepEqual(result, { ok: true, value: 'wasm-ran', level: 'wasm' });
  assert.equal(calls.length, 1);

  const failing = new IsolationLadder({
    wasmRunner: (async () => {
      throw new Error('wasm trap');
    }) as unknown as WasmRunner,
  });
  const denied = await failing.run({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]) },
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'trap');
    assert.match(denied.denied.reason, /wasm 执行器异常：wasm trap/);
  }
});

test('os-sandbox：执行器结果透传；抛错 ⇒ trap', async () => {
  const ladder = new IsolationLadder({
    osRunner: async () => 'ran-in-os',
  });
  const result = await ladder.run<string>({
    asset: assetAt('os-sandbox'),
    payload: source('(() => "x")()', 'x.js'),
  });
  assert.deepEqual(result, { ok: true, value: 'ran-in-os', level: 'os-sandbox' });

  const failing = new IsolationLadder({
    osRunner: async () => {
      throw new Error('sandbox start failed');
    },
  });
  const denied = await failing.run({
    asset: assetAt('os-sandbox'),
    payload: source('(() => "x")()', 'x.js'),
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'trap');
    assert.match(denied.denied.reason, /os-sandbox 执行被拒：sandbox start failed/);
  }
});

test('只可收紧：默认拒绝降档（可读 reason）；allowDowngrade 显式放行', async () => {
  const strict = new IsolationLadder();
  const denied = await strict.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
    level: 'in-process',
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'downgrade-not-allowed');
    assert.match(denied.denied.reason, /资产声明 vm，请求 in-process/);
  }

  const relaxed = new IsolationLadder({ allowDowngrade: true });
  const allowed = await relaxed.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
    level: 'in-process',
  });
  assert.deepEqual(allowed, { ok: true, value: 'x', level: 'in-process' });

  // 收紧（in-process → vm）始终允许，载荷换成源码。
  const tightened = await strict.run<string>({
    asset: assetAt('in-process'),
    payload: source('(() => "tightened")()', 't.js'),
    level: 'vm',
  });
  assert.deepEqual(tightened, { ok: true, value: 'tightened', level: 'vm' });
});

test('档位不可达：不静默降档，reason 说明执行器缺失', async () => {
  const ladder = new IsolationLadder();
  const wasm = await ladder.run({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0]) },
  });
  assert.equal(wasm.ok, false);
  if (!wasm.ok) {
    assert.equal(wasm.denied.code, 'level-unavailable');
    assert.match(wasm.denied.reason, /未注入 wasm 执行器/);
  }

  const os = await ladder.run({
    asset: assetAt('os-sandbox'),
    payload: source('(() => 1)()'),
  });
  assert.equal(os.ok, false);
  if (!os.ok) {
    assert.equal(os.denied.code, 'level-unavailable');
    assert.match(os.denied.reason, /未注入该档的原生执行器/);
  }
});

test('载荷/档位匹配：宿主闭包不能在 vm 档；wasm 载荷不能在 vm 档', async () => {
  const ladder = new IsolationLadder();
  const closure = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
  });
  assert.equal(closure.ok, false);
  if (!closure.ok) {
    assert.equal(closure.denied.code, 'payload-unsupported');
    assert.match(closure.denied.reason, /跨 realm 会得到假隔离/);
  }

  const wasm = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0]) },
  });
  assert.equal(wasm.ok, false);
  if (!wasm.ok) {
    assert.equal(wasm.denied.code, 'payload-unsupported');
    assert.match(wasm.denied.reason, /wasm 载荷需要 wasm 档/);
  }
});

test('未知档位（声明与请求都是 bogus）⇒ 不可达拒（不进入 execute 兜底）', async () => {
  const ladder = new IsolationLadder({ allowDowngrade: true });
  const result = await ladder.run({
    asset: assetAt('bogus' as IsolationLevel),
    payload: source('(() => 1)()'),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.denied.code, 'level-unavailable');
  const typed: IsolationResult<string> = { ok: true, value: 'x', level: 'vm' };
  assert.equal(typed.ok, true);
});
