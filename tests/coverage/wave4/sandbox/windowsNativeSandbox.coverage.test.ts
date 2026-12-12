/**
 * `WindowsNativeSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 真正的原生写隔离要 `attestkern-cli sandbox run`（Rust 侧 DACL 编排），本机**不执行**：
 * `locateCli` 注入缝指向一个假路径，只验证「命令文本落临时文件 + 摘要校验参数」的接线。
 * 平台判定用 `ProcessPlatform` 改写，非 Windows 分支断言 fail-closed 抛错。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import { WindowsNativeSandbox } from '../../../../src/kernel/adapters/sandbox/windowsNativeSandbox.ts';
import { ProcessPlatform, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();

afterEach(() => {
  workspaces.cleanup();
});

const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });

/** 取包装命令中的脚本路径（`--command-file "<path>"`）。 */
const scriptPathOf = (wrapped: string): string => {
  const matched = /--command-file "([^"]+)"/u.exec(wrapped);
  assert.ok(matched !== null, `包装命令缺少 --command-file：${wrapped}`);
  return matched[1] as string;
};

test('非 Windows：wrapCommand 直接抛 fail-closed（提示改 bwrap/seatbelt/unshare）', () => {
  const restore = ProcessPlatform.override('linux');
  try {
    const sandbox = new WindowsNativeSandbox('/ws', { platform: 'linux', locateCli: () => 'x' });
    assert.throws(
      () => sandbox.wrapCommand('echo hi', '/ws'),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code: unknown }).code === ErrorCode.NOT_SUPPORTED &&
        /仅支持 Windows/u.test(error.message),
    );
  } finally {
    restore();
  }
});

test('win32：命令落临时文件（0600/wx），返回带摘要的 sandbox run 调用', () => {
  const workspace = workspaces.create('windows-native');
  const restore = ProcessPlatform.override('win32');
  try {
    const binary = 'C:\\bin\\attestkern-cli.exe';
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => binary,
    });
    assert.equal(sandbox.name, 'windows-native');
    const command = 'echo "a b" && dir';
    const cwd = join(workspace, 'sub');
    const wrapped = sandbox.wrapCommand(command, cwd);
    const scriptPath = scriptPathOf(wrapped);
    // 2026-12-12 CR R4/p22-5：命令原文落 **OS 临时目录**（不在模型可写的仓库里）。
    assert.ok(
      scriptPath.startsWith(join(tmpdir(), 'attestkern-win-sandbox')),
      `命令文件必须在 OS 临时目录：${scriptPath}`,
    );
    assert.equal(scriptPath.startsWith(workspace), false, scriptPath);
    assert.equal(existsSync(scriptPath), true);
    assert.equal(readFileSync(scriptPath, 'utf8'), command);
    if (process.platform !== 'win32') {
      assert.equal(statSync(scriptPath).mode & 0o777, 0o600);
    }
    const digest = createHash('sha256').update(`${cwd}\u0000${command}`).digest('hex').slice(0, 16);
    assert.ok(scriptPath.includes(`cmd-${digest}-`), scriptPath);
    const commandSha = createHash('sha256').update(command, 'utf8').digest('hex');
    assert.ok(wrapped.startsWith(`"${binary.replace(/"/gu, '""')}" sandbox run`), wrapped);
    assert.ok(wrapped.includes(`--workspace "${workspace.replace(/"/gu, '""')}"`), wrapped);
    assert.ok(wrapped.includes(`--command-file "${scriptPath.replace(/"/gu, '""')}"`), wrapped);
    assert.ok(wrapped.includes(`--command-sha256 "${commandSha}"`), wrapped);
    // 命令结束即释放（2026-12-12 CR R4/p22-5）。
    sandbox.releaseWrappedCommand(command, cwd);
    assert.equal(existsSync(scriptPath), false, 'release 后命令文件必须立即删除');
  } finally {
    restore();
  }
});

test('win32：两次包装生成不同脚本文件（随机后缀，不可预测）', () => {
  const workspace = workspaces.create('windows-native-unique');
  const restore = ProcessPlatform.override('win32');
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => 'attestkern-cli.exe',
    });
    const first = scriptPathOf(sandbox.wrapCommand('echo one', workspace));
    const second = scriptPathOf(sandbox.wrapCommand('echo one', workspace));
    assert.notEqual(first, second);
    assert.equal(existsSync(first), true);
    assert.equal(existsSync(second), true);
    sandbox.releaseWrappedCommand('echo one', workspace);
    assert.equal(existsSync(first), false, '同一命令的并发工件必须一并释放');
    assert.equal(existsSync(second), false);
  } finally {
    restore();
  }
});

test('win32：带引号的二进制/工作区路径按 cmd 规则双写转义', () => {
  const workspace = workspaces.create('windows-native-quote');
  const restore = ProcessPlatform.override('win32');
  try {
    const sandbox = new WindowsNativeSandbox(workspace, {
      platform: 'win32',
      locateCli: () => 'C:\\a"b\\attestkern-cli.exe',
    });
    const wrapped = sandbox.wrapCommand('echo hi', workspace);
    assert.ok(wrapped.startsWith('"C:\\a""b\\attestkern-cli.exe" sandbox run'), wrapped);
  } finally {
    restore();
  }
});

test('裁决与 restricted 同源：命令黑名单、网络分类、路径白名单', async () => {
  const workspace = workspaces.create('windows-native-check');
  const sandbox = new WindowsNativeSandbox(workspace, {
    platform: 'win32',
    locateCli: () => 'attestkern-cli.exe',
  });
  const network = await sandbox.check(actionOf('command', 'curl https://example.com'));
  assert.equal(network.allowed, false);
  assert.equal(network.category, 'network');
  const path = await sandbox.check(actionOf('file_write', join(workspace, '..', 'x.txt')));
  assert.equal(path.allowed, false);
  assert.equal(path.category, 'path');
  assert.deepEqual(await sandbox.check(actionOf('file_write', join(workspace, 'x.txt'))), {
    allowed: true,
  });
});

test('rescope：沿用平台与定位器注入，绑定新根', async () => {
  const parent = workspaces.create('windows-native-rescope');
  const child = join(parent, 'child');
  const restore = ProcessPlatform.override('win32');
  try {
    const sandbox = new WindowsNativeSandbox(parent, {
      platform: 'win32',
      locateCli: () => 'attestkern-cli.exe',
    });
    const scoped = sandbox.rescope(child);
    assert.equal(scoped.name, 'windows-native');
    assert.equal((await scoped.check(actionOf('file_write', join(parent, 'x.txt')))).allowed, false);
    assert.equal((await scoped.check(actionOf('file_write', join(child, 'x.txt')))).allowed, true);
    const wrapped = (scoped as WindowsNativeSandbox).wrapCommand('echo hi', child);
    assert.ok(
      scriptPathOf(wrapped).startsWith(join(tmpdir(), 'attestkern-win-sandbox')),
      '命令文件在 OS 临时目录（工作区外）',
    );
    (scoped as WindowsNativeSandbox).releaseWrappedCommand('echo hi', child);
  } finally {
    restore();
  }
});
