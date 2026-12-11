/**
 * 覆盖补测（wave6 / 平台域）：`adapters/isolation/isolationLadder.ts` 与
 * `config/corePortsAssembler.ts` 的探测链。
 *
 * 隔离梯：本文件钉住「所有公开入口仍可达」的拒因（不可达档 / 未知档 / 载荷-档位错配 /
 * vm 逃逸分类），并**如实记录** `execute` 未知档、vm 非 js 载荷、wasm/os 执行器缺失这些
 * 防御性死代码：`admit` 已在更早一层拒绝，公开 API 到不了它们。
 *
 * 沙箱探测：用 `process.platform` 注入 + `probe()` / `isAvailable()` / `describe()` 桩
 * 覆盖 Linux / macOS / Windows / 未知平台四条分支与 strict 三种提示文案；不触碰真实内核、
 * 不启动任何子进程。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { IsolationLadder } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';
import { LinuxLandlockSandbox } from '../../../../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts';
import { MacOsSeatbeltSandbox } from '../../../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';
import { SandboxCapabilityTable } from '../../../../src/kernel/adapters/sandbox/sandboxCapabilityTable.ts';
import { CorePortsAssembler } from '../../../../src/kernel/config/corePortsAssembler.ts';
import type { CapabilityRecord, IsolationLevel } from '../../../../src/contracts/ports/capability.ts';

/** 造一条资产记录（隔离档可指定）。 */
const assetAt = (isolation: IsolationLevel): CapabilityRecord => ({
  asset: { name: 'probe' },
  schemaKind: 'skill',
  lineage: { parents: [], operator: 'test', bornAt: '2026-01-01T00:00:00.000Z' },
  fitness: undefined,
  governance: { trustTier: 'evolved', isolation, state: 'active', ledgerSeq: undefined },
});

/** 在指定平台下执行（结束后原样恢复）。 */
const withPlatform = async (platform: string, body: () => void | Promise<void>): Promise<void> => {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
};

/** 在指定 strict 开关下执行（结束后原样恢复）。 */
const withStrict = async (value: string | undefined, body: () => void | Promise<void>): Promise<void> => {
  const original = process.env.ATTESTKERN_SANDBOX_STRICT;
  if (value === undefined) delete process.env.ATTESTKERN_SANDBOX_STRICT;
  else process.env.ATTESTKERN_SANDBOX_STRICT = value;
  try {
    await body();
  } finally {
    if (original === undefined) delete process.env.ATTESTKERN_SANDBOX_STRICT;
    else process.env.ATTESTKERN_SANDBOX_STRICT = original;
  }
};

test('IsolationLadder：未知档在准入层即拒（execute 的未知档兜底不可达，不伪装覆盖）', async () => {
  const ladder = new IsolationLadder({ allowDowngrade: true });
  const denied = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => 1)()' },
    level: 'bogus' as never,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'level-unavailable');
    assert.match(denied.denied.reason, /不静默降档/u);
  }
});

test('IsolationLadder：vm 非 js 载荷被 admit 拒绝（下游分支不可达）', async () => {
  const ladder = new IsolationLadder();
  const denied = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'closure', run: () => 1 } as never,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.denied.code, 'payload-unsupported');
});

test('IsolationLadder：wasm/os 执行器缺失时如实 level-unavailable，绝不降档执行', async () => {
  const bare = new IsolationLadder();
  for (const level of ['wasm', 'os-sandbox'] as const) {
    const payload =
      level === 'wasm'
        ? ({ kind: 'wasm-module', bytes: new Uint8Array([0, 97, 115, 109]) } as const)
        : ({ kind: 'js-source', code: '(() => 1)()' } as const);
    const denied = await bare.run({ asset: assetAt(level), payload });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.denied.code, 'level-unavailable');
      assert.match(denied.denied.reason, /不静默降档|未注入/u);
    }
  }
});

test('IsolationLadder：vm 的 request.timeoutMs 覆盖默认值，同步死循环被中止', async () => {
  const ladder = new IsolationLadder({ timeoutMs: 0 });
  const denied = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => { while (true) {} })()' },
    timeoutMs: 20,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.denied.code, 'timeout');
});

test('IsolationLadder：Cannot find module 归 escape，而非普通 trap', async () => {
  const ladder = new IsolationLadder();
  const denied = await ladder.run({
    asset: assetAt('vm'),
    payload: { kind: 'js-source', code: '(() => { throw new Error("Cannot find module \'x\'") })()' },
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.denied.code, 'escape');
    assert.match(denied.denied.reason, /触达宿主能力/u);
  }
});

test('IsolationLadder：in-process 支持异步闭包；拒绝同样是 trap 而非外泄', async () => {
  const ladder = new IsolationLadder();
  const ok = await ladder.run({ asset: assetAt('in-process'), payload: { kind: 'closure', run: async () => 7 } });
  assert.deepEqual(ok, { ok: true, value: 7, level: 'in-process' });
  const rejected = await ladder.run({
    asset: assetAt('in-process'),
    payload: { kind: 'closure', run: async () => Promise.reject(new Error('异步拒绝')) },
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.denied.code, 'trap');
});

test('CorePortsAssembler：Linux 探测可用 ⇒ landlock；不可用 + strict ⇒ 抛 ConfigError', async () => {
  const available = vi.spyOn(LinuxLandlockSandbox.prototype, 'probe').mockReturnValue({
    platform: 'linux',
    available: true,
    kernelRelease: '6.1.0',
    landlockAbi: 3,
    securityFsReadable: true,
    helperPath: '/usr/local/bin/attestkern-landlock',
    helperExecutable: true,
    securityFsPath: '/sys/kernel/security/landlock',
    reason: 'ok',
  });
  try {
    await withPlatform('linux', () => {
      assert.equal(CorePortsAssembler.probeDefaultSandbox('/tmp/ws').name, 'linux-landlock');
    });
  } finally {
    available.mockRestore();
  }

  const unavailable = vi.spyOn(LinuxLandlockSandbox.prototype, 'probe').mockReturnValue({
    platform: 'linux',
    available: false,
    kernelRelease: '6.1.0',
    landlockAbi: 3,
    securityFsReadable: true,
    helperPath: null,
    helperExecutable: false,
    securityFsPath: '/sys/kernel/security/landlock',
    reason: 'no helper',
  });
  try {
    await withPlatform('linux', async () => {
      await withStrict('1', () => {
        assert.throws(() => CorePortsAssembler.probeDefaultSandbox('/tmp/ws'), /Landlock 不可用/u);
      });
      await withStrict(undefined, () => {
        const sandbox = CorePortsAssembler.probeDefaultSandbox('/tmp/ws');
        assert.equal(sandbox.name, 'policy');
      });
    });
  } finally {
    unavailable.mockRestore();
  }
});

test('CorePortsAssembler：macOS seatbelt 可用 ⇒ seatbelt；不可用 + strict ⇒ 抛 ConfigError', async () => {
  const available = vi.spyOn(MacOsSeatbeltSandbox.prototype, 'isAvailable').mockReturnValue(true);
  try {
    await withPlatform('darwin', () => {
      assert.equal(CorePortsAssembler.probeDefaultSandbox('/tmp/ws').name, 'macos-seatbelt');
    });
  } finally {
    available.mockRestore();
  }

  const unavailable = vi.spyOn(MacOsSeatbeltSandbox.prototype, 'isAvailable').mockReturnValue(false);
  try {
    await withPlatform('darwin', async () => {
      await withStrict('1', () => {
        assert.throws(() => CorePortsAssembler.probeDefaultSandbox('/tmp/ws'), /sandbox-exec 不可用/u);
      });
    });
  } finally {
    unavailable.mockRestore();
  }
});

test('CorePortsAssembler：Windows 无内核 + strict ⇒ attestkern-cli 提示；未知平台非 strict ⇒ 策略回落', async () => {
  const describe = vi.spyOn(SandboxCapabilityTable, 'describe').mockReturnValue([]);
  try {
    await withPlatform('win32', async () => {
      await withStrict('1', () => {
        assert.throws(() => CorePortsAssembler.probeDefaultSandbox('/tmp/ws'), /attestkern-cli 内核不在位/u);
      });
    });
  } finally {
    describe.mockRestore();
  }

  await withPlatform('freebsd', async () => {
    await withStrict('1', () => {
      assert.throws(() => CorePortsAssembler.probeDefaultSandbox('/tmp/ws'), /attestkern-cli 内核不在位/u);
    });
    await withStrict(undefined, () => {
      const sandbox = CorePortsAssembler.probeDefaultSandbox('/tmp/ws');
      assert.equal(sandbox.name, 'policy');
    });
  });
});
