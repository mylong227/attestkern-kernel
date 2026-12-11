/**
 * 契约测试：缺省沙箱 fail-closed 探测（m6-sandbox-failclosed，M6.3）。
 *
 * 盘点 BLOCKER：旧缺省是 PolicySandbox（危险命令黑名单——未列举的命令放行），
 * README 却称「沙箱缺省拒绝」。新语义（corePortsAssembler.probeDefaultSandbox）：
 *  - 未注入 sandbox ⇒ 探测 OS 级隔离（Landlock / Windows 原生写隔离）；
 *  - 探测到 ⇒ 用之（真实隔离，不再黑名单）；
 *  - 探测不到 + strict（ATTESTKERN_SANDBOX_STRICT=1）⇒ **构造抛错**（负例，本文件主判据）；
 *  - 探测不到 + 非 strict ⇒ PolicySandbox + 显式 warn（不假称隔离）。
 *
 * 自证：把 strict 逻辑变异为「永远回退 PolicySandbox」⇒ 负例变红。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  ConfigFactory,
  MemoryStorage,
  MockModel,
  SilentEventPort,
} from '../../src/index.ts';
import { SandboxCapabilityTable } from '../../src/sandbox.ts';

test('m6-sandbox-failclosed：无 OS 隔离 + strict ⇒ ConfigFactory.build 抛错（负例）', () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-strict-'));
  try {
    // 本机（CI/开发机）探测不到 Landlock/attestkern-cli 时走 fail-closed 抛错；
    // 若本机恰有 OS 隔离（探测命中），该用例退化为「缺省即真隔离」的正例——两种结果都如实。
    process.env['ATTESTKERN_SANDBOX_STRICT'] = '1';
    const sandbox = probeAvailable();
    if (!sandbox) {
      assert.throws(
        () =>
          ConfigFactory.build({
            workspaceRoot,
            maxSteps: 2,
            model: new MockModel(),
            storage: new MemoryStorage(),
            events: new SilentEventPort(),
          }),
        /ATTESTKERN_SANDBOX_STRICT|OS 级隔离/u,
        'strict 模式下无 OS 隔离必须拒绝启动（fail-closed 的最终含义）',
      );
    } else {
      // 探测命中：缺省构造必须成功且**不是** PolicySandbox 黑名单口径。
      const config = ConfigFactory.build({
        workspaceRoot,
        maxSteps: 2,
        model: new MockModel(),
        storage: new MemoryStorage(),
        events: new SilentEventPort(),
      });
      assert.ok(config.sandbox.name !== 'policy', '探测命中时缺省不得落到黑名单策略层');
    }
  } finally {
    delete process.env['ATTESTKERN_SANDBOX_STRICT'];
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

/** 与 corePortsAssembler 相同口径的「本机是否真有 OS 隔离」探测。 */
const probeAvailable = (): boolean => {
  const table = SandboxCapabilityTable.describe(process.cwd());
  const landlock = table.find((entry) => entry.profile === 'landlock');
  const native = table.find((entry) => entry.profile === 'windows-native');
  return landlock?.real === true || native?.real === true;
}

test('非 strict + 无隔离 ⇒ 缺省仍可构造（PolicySandbox 回退，行为兼容）', () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-nonstrict-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
    });
    assert.ok(config.sandbox !== undefined, '非 strict 缺省必须能起跑');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
