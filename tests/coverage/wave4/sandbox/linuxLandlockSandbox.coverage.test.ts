/**
 * `LinuxLandlockSandbox` 覆盖率补测（wave4 / sandbox）。
 *
 * 不执行任何 landlock 系统调用，也不要求 Linux 宿主机：探测的四条判据
 * （平台 / 内核版本 / securityfs 可见性 / helper 可执行）全部经 `LandlockProbeInput`
 * 注入，`probe()` 输出与 `check()/decide()/dryRun()/wrapCommand()` 的 fail-closed 语义
 * 都在此断言。真实 `/sys/kernel/security/landlock` 检查是平台不可达路径（本机 Windows），
 * 其注入缝 `securityFsPath` 已用真实临时文件覆盖「可读/不可读」两态。
 */
import assert from 'node:assert/strict';
import { chmodSync,mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import { ErrorCode } from '../../../../src/contracts/errors/attestError.ts';
import type { SandboxAction } from '../../../../src/contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { LandlockProbeReport } from '../../../../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts';
import { LinuxLandlockSandbox } from '../../../../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts';
import { EnvOverrides, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();
const env = new EnvOverrides();

afterEach(() => {
  env.restore();
  workspaces.cleanup();
  vi.restoreAllMocks();
});

/** 构造裁决动作（`kind` 只取端口契约里的三值，未知值单独 cast）。 */
const actionOf = (kind: SandboxAction['kind'], target: string): SandboxAction => ({ kind, target });

/** 无法通过类型系统构造的「未知动作」：用于覆盖 switch 的 fail-closed default。 */
const unknownAction = { kind: 'network', target: '/tmp/x' } as unknown as SandboxAction;

/** 探测报告工厂（供 dryRun 防御分支的桩使用）。 */
const reportOf = (overrides: Partial<LandlockProbeReport> = {}): LandlockProbeReport => ({
  available: true,
  platform: 'linux',
  kernelRelease: '6.1.0',
  landlockAbi: 2,
  securityFsPath: LinuxLandlockSandbox.SECURITY_FS_PATH,
  securityFsReadable: true,
  helperPath: '/opt/landlock-helper',
  helperExecutable: true,
  reason: 'stub',
  ...overrides,
});

test('probe：四条判据全部成立时报 available，并给出 ABI 与 helper 依据', () => {
  const sandbox = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0-13-amd64',
    securityFsReadable: true,
    helperPath: '/opt/landlock-helper',
    helperExecutable: true,
  });
  const report = sandbox.probe();
  assert.equal(report.available, true);
  assert.equal(report.platform, 'linux');
  assert.equal(report.landlockAbi, 2);
  assert.equal(report.securityFsPath, LinuxLandlockSandbox.SECURITY_FS_PATH);
  assert.equal(report.securityFsReadable, true);
  assert.equal(report.helperPath, '/opt/landlock-helper');
  assert.equal(report.helperExecutable, true);
  assert.match(report.reason, /ABI 2/u);
  assert.match(report.reason, /ATTESTKERN_LANDLOCK_HELPER=\/opt\/landlock-helper/u);
});

test('probe：非 Linux 平台恒不可用，原因指向可替代 profile', () => {
  const sandbox = new LinuxLandlockSandbox('/ws', {
    platform: 'win32',
    kernelRelease: '10.0.22631',
    securityFsReadable: true,
    helperPath: '/opt/landlock-helper',
    helperExecutable: true,
  });
  const report = sandbox.probe();
  assert.equal(report.available, false);
  assert.equal(report.landlockAbi, 6);
  assert.match(report.reason, /非 Linux 平台（win32）/u);
  assert.match(report.reason, /profile seatbelt/u);
});

test('probe：内核版本矩阵 → Landlock ABI 下界（含不可解析）', () => {
  const abiOfRelease = (kernelRelease: string): number | null =>
    new LinuxLandlockSandbox('/ws', {
      platform: 'linux',
      kernelRelease,
      securityFsReadable: true,
      helperPath: '/helper',
      helperExecutable: true,
    }).probe().landlockAbi;
  const cases: readonly (readonly [string, number | null])[] = [
    ['4.19.0', null],
    ['5.12.9', null],
    ['5.13.0', 1],
    ['5.18.19', 1],
    ['5.19.0', 2],
    ['6.1.0', 2],
    ['6.2.0', 3],
    ['6.6.0', 3],
    ['6.7.0', 4],
    ['6.9.0', 4],
    ['6.10.0', 5],
    ['6.11.0', 5],
    ['6.12.0', 6],
    ['7.0.0', 6],
    ['not-a-version', null],
  ];
  for (const [release, expected] of cases) {
    assert.equal(abiOfRelease(release), expected, `内核 ${release} 的 ABI 应为 ${String(expected)}`);
  }
});

test('probe：内核版本满足但 securityfs 不可读 ⇒ fail-closed（LSM 未启用）', () => {
  const report = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: false,
    helperPath: '/helper',
    helperExecutable: true,
  }).probe();
  assert.equal(report.available, false);
  assert.match(report.reason, /LSM 未启用/u);
  assert.match(report.reason, /lsm=/u);
});

test('probe：helper 存在但不可执行 ⇒ fail-closed（不说谎称可用）', () => {
  const report = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/opt/not-executable',
    helperExecutable: false,
  }).probe();
  assert.equal(report.available, false);
  assert.match(report.reason, /不是可执行文件/u);
  assert.match(report.reason, /chmod \+x/u);
});

test('probe：内核支持但未配置 helper ⇒ fail-closed 并解释 Node 无 syscall 直通', () => {
  const report = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: null,
  }).probe();
  assert.equal(report.available, false);
  assert.equal(report.helperPath, null);
  assert.match(report.reason, /未配置 ATTESTKERN_LANDLOCK_HELPER/u);
  assert.match(report.reason, /landlock\(2\)/u);
});

test('probe：缺省输入走真实 process.platform/release，securityfs 路径按平台判定', () => {
  env.set('ATTESTKERN_LANDLOCK_HELPER', undefined);
  const report = new LinuxLandlockSandbox('/ws').probe();
  assert.equal(report.platform, process.platform);
  assert.equal(typeof report.kernelRelease, 'string');
  assert.equal(report.securityFsPath, LinuxLandlockSandbox.SECURITY_FS_PATH);
  if (process.platform !== 'linux') {
    assert.equal(report.available, false);
    assert.equal(report.securityFsReadable, false);
    assert.equal(report.helperPath, null);
    assert.equal(report.helperExecutable, false);
  }
});

test('probe：securityfs 改为真实临时路径后按 R_OK 判定（存在 vs 不存在）', () => {
  const directory = workspaces.create('landlock-fs');
  const readable = workspaces.file(directory, 'landlock', '');
  const readableReport = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    securityFsPath: readable,
    kernelRelease: '6.1.0',
    helperPath: '/helper',
    helperExecutable: true,
  }).probe();
  assert.equal(readableReport.securityFsReadable, true);
  assert.equal(readableReport.available, true);

  const missingReport = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    securityFsPath: join(directory, 'missing'),
    kernelRelease: '6.1.0',
    helperPath: '/helper',
    helperExecutable: true,
  }).probe();
  assert.equal(missingReport.securityFsReadable, false);
  assert.equal(missingReport.available, false);
});

test('probe：helper 可执行性缺省走 X_OK 检查（真实可执行文件 vs 不存在）', () => {
  const directory = workspaces.create('landlock-helper');
  // X_OK 在 POSIX 看真实的可执行位：writeFileSync 缺省 0o644 不可执行，先补 chmod 0o755；
  // win32 无可执行位概念（accessSync X_OK 恒过），chmod 为 no-op 但保持同一代码路径。
  const helper = workspaces.file(directory, 'helper', '#!/bin/sh\n');
  chmodSync(helper, 0o755);
  const found = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: helper,
  }).probe();
  assert.equal(found.helperExecutable, true);
  assert.equal(found.available, true);

  const missing = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: join(directory, 'missing-helper'),
  }).probe();
  assert.equal(missing.helperExecutable, false);
  assert.equal(missing.available, false);
});

test('probe：helper 路径缺省读 ATTESTKERN_LANDLOCK_HELPER（trim、空串视为未配置）', () => {
  const directory = workspaces.create('landlock-env');
  const helper = workspaces.file(directory, 'helper', '');
  env.set('ATTESTKERN_LANDLOCK_HELPER', `  ${helper}  `);
  const configured = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperExecutable: true,
  }).probe();
  assert.equal(configured.helperPath, helper);
  assert.equal(configured.available, true);

  env.set('ATTESTKERN_LANDLOCK_HELPER', '   ');
  const blank = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
  }).probe();
  assert.equal(blank.helperPath, null);
  assert.equal(blank.available, false);
});

test('decide/check：探测不过时一律 os 类拒绝（同步与异步同策略）', async () => {
  const sandbox = new LinuxLandlockSandbox('/ws', { platform: 'win32', kernelRelease: '10.0' });
  const target = actionOf('command', 'ls');
  const decided = sandbox.decide(target);
  assert.equal(decided.allowed, false);
  assert.equal(decided.category, 'os');
  assert.match(String(decided.reason), /landlock 不可用/u);
  const checked = await sandbox.check(target);
  assert.deepEqual(checked, decided);
});

test('decide/check：可用时写限 workspace、读与命令放行、未知动作拒绝', async () => {
  const workspace = workspaces.create('landlock-policy');
  const sandbox = new LinuxLandlockSandbox(workspace, {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/helper',
    helperExecutable: true,
  });
  assert.deepEqual(sandbox.decide(actionOf('file_write', join(workspace, 'a.txt'))), {
    allowed: true,
  });
  const escape = sandbox.decide(actionOf('file_write', join(workspace, '..', 'outside.txt')));
  assert.equal(escape.allowed, false);
  assert.equal(escape.category, 'path');
  assert.match(String(escape.reason), /写操作仅限 workspace/u);
  assert.deepEqual(await sandbox.check(actionOf('file_read', '/etc/passwd')), { allowed: true });
  assert.deepEqual(await sandbox.check(actionOf('command', 'ls')), { allowed: true });
  const unknown = sandbox.decide(unknownAction);
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.category, 'other');
  assert.match(String(unknown.reason), /未知动作/u);
});

test('dryRun：可用时给出 helper --workspace 命令行，不可用时为空数组', () => {
  const available = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/opt/helper',
    helperExecutable: true,
  });
  assert.deepEqual(available.dryRun('sh', ['-c', 'id'], '/work'), [
    '/opt/helper',
    '--workspace',
    '/work',
    '--',
    'sh',
    '-c',
    'id',
  ]);
  const unavailable = new LinuxLandlockSandbox('/ws', { platform: 'darwin' });
  assert.deepEqual(unavailable.dryRun('sh', [], '/work'), []);
});

test('dryRun：available 为真但 helperPath 为 null 的防御分支返回空数组', () => {
  const sandbox = new LinuxLandlockSandbox('/ws', { platform: 'darwin' });
  vi.spyOn(sandbox, 'probe').mockReturnValue(reportOf({ available: true, helperPath: null }));
  assert.deepEqual(sandbox.dryRun('sh', [], '/work'), []);
});

test('wrapCommand：helper 可用时把 shell 命令包进 helper，不可用时抛 fail-closed 错误', () => {
  const available = new LinuxLandlockSandbox('/work', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/opt/helper',
    helperExecutable: true,
  });
  const wrapped = available.wrapCommand('echo hi', '/work');
  assert.equal(
    wrapped,
    `'/opt/helper' '--workspace' '${resolve('/work')}' '--' '/bin/sh' '-c' 'echo hi'`,
  );

  const unavailable = new LinuxLandlockSandbox('/work', { platform: 'win32' });
  assert.throws(
    () => unavailable.wrapCommand('echo hi', '/work'),
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error as { code: unknown }).code === ErrorCode.NOT_READY &&
      /fail-closed/u.test(error.message),
  );
});

test('wrapCommand：cwd 越界（不在沙箱根内）⇒ fail-closed', () => {
  const available = new LinuxLandlockSandbox('/work', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/opt/helper',
    helperExecutable: true,
  });
  assert.throws(
    () => available.wrapCommand('echo hi', '/elsewhere'),
    /沙箱拒绝 cwd/u,
    'helper 的唯一可写根必须是构造期根（R4/p22-4）',
  );
});

test('rescope：绑定新工作区、沿用同一探测输入', () => {
  const sandbox = new LinuxLandlockSandbox('/parent', {
    platform: 'linux',
    kernelRelease: '6.1.0',
    securityFsReadable: true,
    helperPath: '/helper',
    helperExecutable: true,
  });
  const scoped = sandbox.rescope('/child') as LinuxLandlockSandbox;
  assert.notEqual(scoped, sandbox);
  assert.equal(scoped.name, 'linux-landlock');
  assert.equal(scoped.decide(actionOf('file_write', '/parent/out.txt')).allowed, false);
  assert.equal(scoped.decide(actionOf('file_write', '/child/ok.txt')).allowed, true);
});

test('LinuxLandlockSandbox 常量与 name 是稳定契约', () => {
  assert.equal(LinuxLandlockSandbox.SECURITY_FS_PATH, '/sys/kernel/security/landlock');
  assert.equal(LinuxLandlockSandbox.HELPER_ENV, 'ATTESTKERN_LANDLOCK_HELPER');
  assert.equal(LinuxLandlockSandbox.MIN_KERNEL_MAJOR, 5);
  assert.equal(LinuxLandlockSandbox.MIN_KERNEL_MINOR, 13);
  assert.equal(new LinuxLandlockSandbox('/ws').name, 'linux-landlock');
});

// 目录创建（mkdirSync）只为证明 securityfs 判定不依赖目录类型；失败同样回落 false。
test('probe：securityfs 指向目录也算可读（access 只查权限位）', () => {
  const directory = workspaces.create('landlock-dir');
  const sub = join(directory, 'security-landlock');
  mkdirSync(sub);
  const report = new LinuxLandlockSandbox('/ws', {
    platform: 'linux',
    securityFsPath: sub,
    kernelRelease: '6.1.0',
    helperPath: '/helper',
    helperExecutable: true,
  }).probe();
  assert.equal(report.securityFsReadable, true);
  assert.equal(report.available, true);
});
