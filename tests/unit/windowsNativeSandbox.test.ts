/**
 * Windows 原生沙箱判据（2026-11-08 闭环）。
 *
 * 背景：`WindowsNativeSandbox` 此前没有任何直接用例——只有能力表/构造层断言；
 * CI 的真实容器 canary 又只在 Linux 跑。本文件用注入的平台/定位器在任意平台验证：
 *  1. 非 Windows 必须 fail-closed；
 *  2. 包装命令带上 `sandbox run --workspace` 与 `--command-file`，命令原文落盘可复核；
 *  3. 定位器缺失时原样抛出（不静默退回策略档）；
 *  4. 裁决面与 restricted 同源（工作区外拒绝）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { WindowsNativeSandbox } from '../../src/kernel/adapters/sandbox/windowsNativeSandbox.ts';

/** 平台中立的「工作区外绝对路径」。 */
const OUTSIDE = process.platform === 'win32' ? 'D:/Windows/system.ini' : '/etc/passwd';

test('[windows-native] 包装命令含启动器/工作区/命令文件，且命令原文落盘', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-kernel-win-sandbox-'));
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => 'C:\\bin\\attestkern-cli.exe',
    });
    const command = 'echo "hello & goodbye"';
    const wrapped = sandbox.wrapCommand(command, 'C:\\ws');
    assert.match(wrapped, /^"C:\\bin\\attestkern-cli\.exe" sandbox run /u);
    assert.match(wrapped, /--workspace "[^"]+"/u);
    assert.match(wrapped, /--command-file "[^"]+"/u);
    const scriptDir = join(workspace, '.attestkern', 'sandbox');
    const files = readdirSync(scriptDir);
    assert.equal(files.length, 1);
    assert.equal(readFileSync(join(scriptDir, files[0] ?? ''), 'utf8'), command);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('[windows-native] 非 Windows 平台拒绝包装（fail-closed）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-kernel-win-sandbox-'));
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'linux',
      locateCli: () => '/usr/bin/attestkern-cli',
    });
    assert.throws(() => sandbox.wrapCommand('echo hi', '/ws'), /仅支持 Windows/u);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('[windows-native] 定位器缺失时原样抛出，不静默退回策略档', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-kernel-win-sandbox-'));
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => {
        throw new Error('attestkern-cli 不在位');
      },
    });
    assert.throws(() => sandbox.wrapCommand('echo hi', 'C:\\ws'), /attestkern-cli 不在位/u);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('[windows-native] 裁决面与 restricted 同源：工作区外拒绝、工作区内放行', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-kernel-win-sandbox-'));
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => 'C:\\bin\\attestkern-cli.exe',
    });
    assert.equal(sandbox.name, 'windows-native');
    const outside = await sandbox.check({ kind: 'file_read', target: OUTSIDE });
    assert.equal(outside.allowed, false);
    assert.equal(outside.category, 'path');
    const inside = await sandbox.check({ kind: 'file_read', target: join(workspace, 'a.ts') });
    assert.equal(inside.allowed, true);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
