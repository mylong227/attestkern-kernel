/**
 * `SandboxCapabilityTable` 覆盖率补测（wave4 / sandbox）。
 *
 * 能力表**不 spawn 进程**：平台、命令存在性、Landlock 探测报告全部注入。这里把
 * 「平台 × 二进制 × 提权 × Landlock」的组合逐条钉住，并验证 `format()` 的两种提示行。
 * `AttestCliLocator.tryLocate` 用 spy 固定返回值，避免依赖本机是否构建过 attestkern-cli。
 */
import assert from 'node:assert/strict';
import { delimiter } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { SandboxCapabilityEntry } from '../../../../src/kernel/adapters/sandbox/sandboxCapabilityTable.ts';
import { SandboxCapabilityTable } from '../../../../src/kernel/adapters/sandbox/sandboxCapabilityTable.ts';
import type { LandlockProbeReport } from '../../../../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts';
import { attestCliLocator } from '../../../../src/kernel/security/attestCliLocator.ts';
import { EnvOverrides, TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();
const env = new EnvOverrides();

afterEach(() => {
  vi.restoreAllMocks();
  env.restore();
  workspaces.cleanup();
});

const landlockOf = (available: boolean): LandlockProbeReport => ({
  available,
  platform: 'linux',
  kernelRelease: '6.1.0',
  landlockAbi: 2,
  securityFsPath: '/sys/kernel/security/landlock',
  securityFsReadable: available,
  helperPath: available ? '/opt/helper' : null,
  helperExecutable: available,
  reason: available ? 'landlock ready' : 'landlock unavailable',
});

const entryOf = (
  entries: readonly SandboxCapabilityEntry[],
  profile: SandboxCapabilityEntry['profile'],
): SandboxCapabilityEntry => {
  const found = entries.find((entry) => entry.profile === profile);
  assert.ok(found !== undefined, `能力表缺少 ${profile}`);
  return found;
};

test('describe：默认输入（真实平台/PATH/Landlock 探测）产出 10 条且顺序稳定', () => {
  const entries = SandboxCapabilityTable.describe('/ws');
  assert.equal(entries.length, SandboxCapabilityTable.PROFILES.length);
  assert.deepEqual(
    entries.map((entry) => entry.profile),
    SandboxCapabilityTable.PROFILES,
  );
  assert.deepEqual(SandboxCapabilityTable.PROFILES, [
    'passthrough',
    'policy',
    'restricted',
    'windows-native',
    'landlock',
    'seatbelt',
    'bwrap',
    'unshare',
    'wsl-bwrap',
    'container',
  ]);
});

test('policyEntries：passthrough/policy/restricted 在所有平台真机可达，提权影响提示', () => {
  const plain = SandboxCapabilityTable.describe('/ws', {
    platform: 'linux',
    commandExists: () => false,
    landlock: landlockOf(false),
  });
  for (const profile of ['passthrough', 'policy', 'restricted'] as const) {
    const entry = entryOf(plain, profile);
    assert.equal(entry.real, true, `${profile} 不依赖 OS 能力`);
    assert.equal(entry.backend, profile);
  }
  assert.notEqual(entryOf(plain, 'restricted').actionable, '');
  assert.equal(entryOf(plain, 'policy').actionable, '');
  assert.notEqual(entryOf(plain, 'passthrough').actionable, '');

  const elevated = SandboxCapabilityTable.describe('/ws', {
    platform: 'linux',
    elevated: true,
    commandExists: () => false,
    landlock: landlockOf(false),
  });
  assert.equal(entryOf(elevated, 'restricted').actionable, '');
  assert.notEqual(entryOf(elevated, 'restricted').basis, entryOf(plain, 'restricted').basis);
});

test('windowsNativeEntry：非 Windows 恒不可达；Windows 按 attestkern-cli 定位结果二分', () => {
  const otherPlatform = SandboxCapabilityTable.describe('/ws', {
    platform: 'darwin',
    commandExists: () => false,
    landlock: landlockOf(false),
  });
  const missingPlatform = entryOf(otherPlatform, 'windows-native');
  assert.equal(missingPlatform.real, false);
  assert.notEqual(missingPlatform.actionable, '');

  const locate = vi.spyOn(attestCliLocator, 'tryLocate').mockReturnValue(undefined);
  const missingBinary = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'win32',
      commandExists: () => false,
      landlock: landlockOf(false),
    }),
    'windows-native',
  );
  assert.equal(missingBinary.real, false);
  assert.match(missingBinary.basis, /attestkern-cli/u);
  assert.notEqual(missingBinary.actionable, '');

  locate.mockReturnValue('C:\\native\\attestkern-cli.exe');
  const ready = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'win32',
      commandExists: () => false,
      landlock: landlockOf(false),
    }),
    'windows-native',
  );
  assert.equal(ready.real, true);
  assert.match(ready.basis, /attestkern-cli\.exe/u);
  assert.equal(ready.actionable, '');
});

test('landlockEntry：判定委托探测报告（可用→real 且无提示；不可用→带可执行提示）', () => {
  const ready = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      commandExists: () => false,
      landlock: landlockOf(true),
    }),
    'landlock',
  );
  assert.equal(ready.real, true);
  assert.equal(ready.basis, 'landlock ready');
  assert.equal(ready.actionable, '');

  const blocked = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      commandExists: () => false,
      landlock: landlockOf(false),
    }),
    'landlock',
  );
  assert.equal(blocked.real, false);
  assert.equal(blocked.basis, 'landlock unavailable');
  assert.notEqual(blocked.actionable, '');
});

test('osEntries：平台不匹配、平台匹配但缺二进制、平台匹配且就绪三种口径', () => {
  const linux = SandboxCapabilityTable.describe('/ws', {
    platform: 'linux',
    commandExists: (command) => command === 'bwrap' || command === 'unshare',
    landlock: landlockOf(false),
  });
  assert.equal(entryOf(linux, 'bwrap').real, true);
  assert.equal(entryOf(linux, 'bwrap').actionable, '');
  assert.equal(entryOf(linux, 'unshare').real, true);
  const seatbeltOnLinux = entryOf(linux, 'seatbelt');
  assert.equal(seatbeltOnLinux.real, false);
  assert.match(seatbeltOnLinux.basis, /darwin/u);
  assert.match(seatbeltOnLinux.actionable, /darwin/u);

  const linuxMissing = SandboxCapabilityTable.describe('/ws', {
    platform: 'linux',
    commandExists: () => false,
    landlock: landlockOf(false),
  });
  assert.equal(entryOf(linuxMissing, 'bwrap').real, false);
  assert.notEqual(entryOf(linuxMissing, 'bwrap').actionable, '');

  const darwin = SandboxCapabilityTable.describe('/ws', {
    platform: 'darwin',
    commandExists: (command) => command === 'sandbox-exec',
    landlock: landlockOf(false),
  });
  assert.equal(entryOf(darwin, 'seatbelt').real, true);
  assert.equal(entryOf(darwin, 'seatbelt').actionable, '');

  const win32 = SandboxCapabilityTable.describe('/ws', {
    platform: 'win32',
    commandExists: (command) => command === 'wsl.exe',
    landlock: landlockOf(false),
  });
  assert.equal(entryOf(win32, 'wsl-bwrap').real, true);
  assert.equal(entryOf(win32, 'wsl-bwrap').actionable, '');
  assert.equal(entryOf(win32, 'bwrap').real, false);
});

test('containerEntry：docker 优先、其次 podman、都没有则不可达并给安装提示', () => {
  const docker = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      commandExists: (command) => command === 'docker',
      landlock: landlockOf(false),
    }),
    'container',
  );
  assert.equal(docker.real, true);
  assert.match(docker.basis, /docker/u);
  assert.notEqual(docker.actionable, '');

  const podman = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      commandExists: (command) => command === 'podman',
      landlock: landlockOf(false),
    }),
    'container',
  );
  assert.equal(podman.real, true);
  assert.match(podman.basis, /podman/u);

  const none = entryOf(
    SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      commandExists: () => false,
      landlock: landlockOf(false),
    }),
    'container',
  );
  assert.equal(none.real, false);
  assert.notEqual(none.actionable, '');
});

test('默认 commandExists：在 PATH 上按平台后缀做纯文件系统扫描（docker / docker.exe）', () => {
  const binDir = workspaces.create('capability-path');
  const originalPath = process.env['PATH'];
  try {
    env.set('PATH', binDir);
    workspaces.file(binDir, 'docker.exe', '');
    const win32 = SandboxCapabilityTable.describe('/ws', {
      platform: 'win32',
      landlock: landlockOf(false),
    });
    assert.equal(entryOf(win32, 'container').real, true);

    env.set('PATH', `${binDir}${delimiter}`);
    const linux = SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      landlock: landlockOf(false),
    });
    assert.equal(entryOf(linux, 'container').real, false);

    env.set('PATH', undefined);
    const noPath = SandboxCapabilityTable.describe('/ws', {
      platform: 'linux',
      landlock: landlockOf(false),
    });
    assert.equal(entryOf(noPath, 'container').real, false);
  } finally {
    if (originalPath !== undefined) process.env['PATH'] = originalPath;
  }
});

test('format：逐条给出状态与依据，提示行按 real 区分「提示/可执行」', () => {
  const entries: readonly SandboxCapabilityEntry[] = [
    { profile: 'policy', backend: 'policy', real: true, basis: 'basis-policy', actionable: '' },
    {
      profile: 'passthrough',
      backend: 'passthrough',
      real: true,
      basis: 'basis-pass',
      actionable: 'hint-pass',
    },
    {
      profile: 'bwrap',
      backend: 'linux-bwrap',
      real: false,
      basis: 'basis-bwrap',
      actionable: 'install-bwrap',
    },
    { profile: 'container', backend: 'container', real: false, basis: 'basis-container', actionable: '' },
  ];
  const lines = SandboxCapabilityTable.format(entries).split('\n');
  assert.match(lines[0] as string, /沙箱后端能力表/u);
  assert.equal(lines[1], '--------------------------------------------------');
  assert.match(lines[2] as string, /policy/u);
  assert.match(lines[2] as string, /可达/u);
  assert.match(lines[2] as string, /basis-policy/u);
  assert.match(lines[3] as string, /passthrough/u);
  assert.match(lines[4] as string, /提示：hint-pass/u);
  assert.match(lines[5] as string, /不可达/u);
  assert.match(lines[5] as string, /basis-bwrap/u);
  assert.match(lines[6] as string, /可执行：install-bwrap/u);
  assert.match(lines[7] as string, /container/u);
  assert.match(lines[7] as string, /不可达/u);
  assert.equal(lines.length, 8);
});


test('SandboxCapabilityTable.networkIsolation：配置档位与真实隔离强度分层报告', () => {
  const linuxHard = SandboxCapabilityTable.networkIsolation({ mode: 'blocked' }, 'linux', () => true);
  assert.equal(linuxHard.level, 'hard-block');
  assert.equal(linuxHard.osEnforced, true);

  const windowsProxy = SandboxCapabilityTable.networkIsolation({ proxyPort: 8080 }, 'win32', () => false);
  assert.equal(windowsProxy.level, 'proxy-enforced');
  assert.equal(windowsProxy.osEnforced, false);
  assert.ok(windowsProxy.limitations.some((line) => line.includes('代理环境变量')));

  const advisory = SandboxCapabilityTable.networkIsolation({ mode: 'blocked' }, 'darwin', () => false);
  assert.equal(advisory.level, 'advisory');
  assert.equal(SandboxCapabilityTable.withCanary(advisory, false).level, 'advisory');
  const canary = SandboxCapabilityTable.withCanary(advisory, true);
  assert.equal(canary.level, 'hard-block');
  assert.equal(canary.limitations.length, 0);

  const none = SandboxCapabilityTable.networkIsolation({}, 'linux', () => false);
  assert.equal(none.level, 'none');
});
