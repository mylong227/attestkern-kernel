/**
 * 覆盖补测：`src/kernel/adapters/isolation/isolationLadder.ts`。
 *
 * 既有用例钉了四档的**主承诺**；本文件补齐分支面（wave5 自查口径下该文件此前零覆盖）：
 * - `in-process` 的 trap 拒因（载荷抛错绝不外泄）；
 * - `vm` 的六条出口：正常求值 / 动态 import 拒绝 / 返回函数拒绝 / thenable 拒绝 /
 *   超时 / 触达宿主能力（escape）/ 其它异常（trap）/ 缺省 filename；
 * - `wasm` 与 `os-sandbox` 注入执行器的成功与 trap 两条路径；
 * - 只可收紧（默认拒 / allowDowngrade 放行）与载荷-档位匹配；
 * - `available()` 四档 + 未知档。
 *
 * 诚实边界：`execute` 的未知档兜底、`runInVm` 的非 js-source 分支、`runInWasm` /
 * `runInOsSandbox` 的「执行器缺失」分支在 `admit` 之后**不可达**（准入已拒绝），
 * 属防御性死代码，不在本文件伪装覆盖。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { IsolationLadder } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';
import type { CapabilityRecord, IsolationLevel } from '../../../../src/contracts/ports/capability.ts';
import type { IsolationResult } from '../../../../src/contracts/ports/runtime/isolation/isolationResult.ts';

/** 造一条资产记录（隔离档可指定）。 */
const assetAt = (isolation: IsolationLevel): CapabilityRecord => ({
  asset: { name: 'probe' },
  schemaKind: 'skill',
  lineage: { parents: [], operator: 'test', bornAt: '2026-01-01T00:00:00.000Z' },
  fitness: undefined,
  governance: { trustTier: 'evolved', isolation, state: 'active', ledgerSeq: undefined },
});

test('available：四档可达性如实申报，未知档一律不可达', () => {
  const bare = new IsolationLadder();
  assert.equal(bare.available('in-process'), true);
  assert.equal(bare.available('vm'), true);
  assert.equal(bare.available('wasm'), false);
  assert.equal(bare.available('os-sandbox'), false);
  assert.equal(bare.available('bogus' as IsolationLevel), false);

  const full = new IsolationLadder({
    wasmRunner: (async () => ({ ok: true, value: 1, level: 'wasm' })) as never,
    osRunner: async () => 2,
  });
  assert.equal(full.available('wasm'), true);
  assert.equal(full.available('os-sandbox'), true);
});

test('in-process：闭包结果逐位返回；载荷抛错归 trap 而非外泄', async () => {
  const ladder = new IsolationLadder();
  const ok = await ladder.run({ asset: assetAt('in-process'), payload: { kind: 'closure', run: () => 42 } });
  assert.deepEqual(ok, { ok: true, value: 42, level: 'in-process' });

  const failed = await ladder.run({
    asset: assetAt('in-process'),
    payload: {
      kind: 'closure',
      run: () => {
        throw new Error('载荷内部失败');
      },
    },
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.denied.code, 'trap');
    assert.match(failed.denied.reason, /载荷内部失败/u);
  }
});

test('vm：正常求值返回同步值；缺省 filename 也走通', async () => {
  const ladder = new IsolationLadder();
  const result = await ladder.run<number>({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => 6 * 7)()' },
  });
  assert.deepEqual(result, { ok: true, value: 42, level: 'vm' });
});

test('vm：动态 import（含注释夹层）⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  for (const code of ["(() => import('node:fs'))()", "(() => import/*x*/('node:fs'))()"]) {
    const result = await ladder.run({
      asset: assetAt('vm'),
      payload: { kind: 'js-source', code, filename: 'import.js' },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.denied.code, 'payload-unsupported');
      assert.match(result.denied.reason, /动态 import/u);
    }
  }
});

test('vm：返回函数（未自求值）⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  const result = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '() => 1', filename: 'lazy.js' },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.denied.reason, /必须自求值/u);
});

test('vm：返回 Promise/thenable ⇒ payload-unsupported', async () => {
  const ladder = new IsolationLadder();
  const direct = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => Promise.resolve(1))()' },
  });
  assert.equal(direct.ok, false);
  if (!direct.ok) assert.match(direct.denied.reason, /Promise\/thenable/u);

  const thenable = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => ({ then: () => undefined }))()' },
  });
  assert.equal(thenable.ok, false);
  if (!thenable.ok) assert.match(thenable.denied.reason, /Promise\/thenable/u);
});

test('vm：同步死循环被 V8 timeout 中止 ⇒ timeout 拒因', async () => {
  const ladder = new IsolationLadder({ timeoutMs: 20 });
  const result = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => { while (true) {} })()' },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.denied.code, 'timeout');
    assert.match(result.denied.reason, /超时/u);
  }
});

test('vm：触达宿主能力（require / process）⇒ escape', async () => {
  const ladder = new IsolationLadder();
  for (const code of ['(() => require("node:fs"))()', '(() => process.exit(0))()']) {
    const result = await ladder.run({
      asset: assetAt('vm'),
      payload: { kind: 'js-source', code },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.denied.code, 'escape');
      assert.match(result.denied.reason, /触达宿主能力/u);
    }
  }
});

test('vm：其它运行时异常 ⇒ trap', async () => {
  const ladder = new IsolationLadder();
  const result = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => { throw new TypeError("自定义失败") })()' },
  });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.denied.code, 'trap');
    assert.match(result.denied.reason, /自定义失败/u);
  }
});

test('wasm：注入执行器 ⇒ 结论原样透传；执行器抛错 ⇒ trap', async () => {
  const okLadder = new IsolationLadder({
    wasmRunner: (async (request: { readonly payload: unknown }) => {
      const entry = (request.payload as { readonly entry?: string }).entry;
      return { ok: true, value: `wasm:${String(entry)}`, level: 'wasm' } as IsolationResult<unknown>;
    }) as never,
  });
  const ok = await okLadder.run({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]), entry: 'run' },
  });
  assert.deepEqual(ok, { ok: true, value: 'wasm:run', level: 'wasm' });

  const failing = new IsolationLadder({
    wasmRunner: async () => {
      throw new Error('wasm 运行时崩了');
    },
  });
  const failed = await failing.run({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]) },
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.denied.code, 'trap');
    assert.match(failed.denied.reason, /wasm 运行时崩了/u);
  }
});

test('wasm：执行器自己给出拒绝结论时不被阶梯改写', async () => {
  const ladder = new IsolationLadder({
    wasmRunner: async () => ({
      ok: false,
      denied: { code: 'trap', level: 'wasm', reason: '档位内判定：fuel 超限' },
    }),
  });
  const result = await ladder.run({
    asset: assetAt('wasm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]) },
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.denied.reason, /fuel 超限/u);
});

test('os-sandbox：注入执行器 ⇒ 结果按调用方 T 搬回；抛错 ⇒ trap；未注入 ⇒ level-unavailable', async () => {
  const withRunner = new IsolationLadder({ osRunner: async () => ({ ran: true }) });
  const ok = await withRunner.run<{ readonly ran: boolean }>({
    asset: assetAt('os-sandbox'),
    payload: { kind: 'js-source', code: '(() => 1)()' },
  });
  assert.deepEqual(ok, { ok: true, value: { ran: true }, level: 'os-sandbox' });

  const failing = new IsolationLadder({
    osRunner: async () => {
      throw new Error('沙箱启动失败');
    },
  });
  const failed = await failing.run({
    asset: assetAt('os-sandbox'),
    payload: { kind: 'js-source', code: '(() => 1)()' },
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.denied.code, 'trap');
    assert.match(failed.denied.reason, /沙箱启动失败/u);
  }

  const bare = new IsolationLadder();
  const denied = await bare.run({
    asset: assetAt('os-sandbox'),
    payload: { kind: 'js-source', code: '(() => 1)()' },
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'level-unavailable');
    assert.match(denied.denied.reason, /不静默降档/u);
  }
});

test('只可收紧：默认拒降档，allowDowngrade 才放行；收紧永远允许', async () => {
  const strict = new IsolationLadder();
  const denied = await strict.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
    level: 'in-process',
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.denied.code, 'downgrade-not-allowed');

  const relaxed = new IsolationLadder({ allowDowngrade: true });
  const allowed = await relaxed.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
    level: 'in-process',
  });
  assert.deepEqual(allowed, { ok: true, value: 'x', level: 'in-process' });

  const tightened = await strict.run<string>({
    asset: assetAt('in-process'),
    payload: { kind: 'js-source', code: '(() => "tight")()' },
    level: 'vm',
  });
  assert.deepEqual(tightened, { ok: true, value: 'tight', level: 'vm' });
});

test('载荷-档位匹配：闭包进 vm / wasm 载荷进 vm 都拒（不假装隔离）', async () => {
  const ladder = new IsolationLadder();
  const closureOnVm = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 'x' },
    level: 'vm',
  });
  assert.equal(closureOnVm.ok, false);
  if (!closureOnVm.ok) {
    assert.equal(closureOnVm.denied.code, 'payload-unsupported');
    assert.match(closureOnVm.denied.reason, /跨 realm 会得到假隔离/u);
  }

  const wasmOnVm = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]) },
  });
  assert.equal(wasmOnVm.ok, false);
  if (!wasmOnVm.ok) {
    assert.equal(wasmOnVm.denied.code, 'payload-unsupported');
    assert.match(wasmOnVm.denied.reason, /wasm 载荷需要 wasm 档/u);
  }
});
