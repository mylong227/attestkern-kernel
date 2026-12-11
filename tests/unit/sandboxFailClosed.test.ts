/**
 * 契约测试：缺省沙箱 fail-closed 探测（m6-sandbox-failclosed，M6.3）。
 *
 * 盘点 BLOCKER：旧缺省是 PolicySandbox（危险命令黑名单——未列举的命令放行），
 * README 却称「沙箱缺省拒绝」。新语义（`CorePortsAssembler.probeDefaultSandbox`）：
 *  - 未注入 sandbox ⇒ 探测 OS 级隔离（Landlock / Windows 原生写隔离 / macOS seatbelt）；
 *  - 探测到 ⇒ 用之（真实隔离，不再黑名单）；
 *  - 探测不到 + strict（ATTESTKERN_SANDBOX_STRICT=1）⇒ **构造抛错**（负例）；
 *  - 探测不到 + 非 strict ⇒ PolicySandbox 且禁用命令 + 显式 warn（不假称隔离）。
 *
 * 2026-12-11 CR P1-6：判据改为**确定性**的——探测输入可注入（`SandboxProbeInput`），
 * 负例与正例在同一台机器上都实跑；不再用「本机探测结果」决定跑哪一条分支，也不再用
 * 被测逻辑自己的探测当裁判（探测谎报只会让用例变绿）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CorePortsAssembler } from '../../src/kernel/config/corePortsAssembler.ts';

/** 在临时工作区里跑一次探测，并保证清理。 */
const probeInTempDir = (strict: boolean, input: Parameters<typeof CorePortsAssembler.probeDefaultSandbox>[1]) => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-strict-'));
  const previous = process.env['ATTESTKERN_SANDBOX_STRICT'];
  try {
    if (strict) process.env['ATTESTKERN_SANDBOX_STRICT'] = '1';
    else delete process.env['ATTESTKERN_SANDBOX_STRICT'];
    return CorePortsAssembler.probeDefaultSandbox(workspaceRoot, input);
  } finally {
    if (previous === undefined) delete process.env['ATTESTKERN_SANDBOX_STRICT'];
    else process.env['ATTESTKERN_SANDBOX_STRICT'] = previous;
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
};

test('strict + 探测不到 OS 隔离 ⇒ 拒绝启动（fail-closed 的最终含义）', () => {
  assert.throws(
    () => probeInTempDir(true, { platform: 'linux', landlockAvailable: false }),
    /ATTESTKERN_SANDBOX_STRICT|OS 级隔离/u,
  );
});

test('strict + 探测到 OS 隔离 ⇒ 启动并用真实隔离后端（不是黑名单）', () => {
  const sandbox = probeInTempDir(true, { platform: 'linux', landlockAvailable: true });
  assert.equal(sandbox.name, 'linux-landlock');
  assert.notEqual(sandbox.name, 'policy');
});

test('非 strict + 探测不到隔离 ⇒ 回退 PolicySandbox（行为兼容，且不假称隔离）', () => {
  const sandbox = probeInTempDir(false, { platform: 'linux', landlockAvailable: false });
  assert.equal(sandbox.name, 'policy');
});

test('Windows 原生写隔离：可用即用，不可用且 strict 则拒绝', () => {
  assert.throws(
    () => probeInTempDir(true, { platform: 'win32', windowsNativeAvailable: false }),
    /ATTESTKERN_SANDBOX_STRICT|OS 级隔离/u,
  );
  const sandbox = probeInTempDir(true, { platform: 'win32', windowsNativeAvailable: true });
  assert.notEqual(sandbox.name, 'policy');
});
