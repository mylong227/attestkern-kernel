/**
 * 覆盖补测：`src/kernel/config/dpapi.ts`（**零真实 DPAPI 调用**）。
 *
 * `node:child_process` 整体被替换为可编程桩：Windows 分支用 fake `spawnSync` 走成功/失败/
 * 退出码/启动错误四条路径；非 Windows 分支用 `available()` 打桩走「不可用即抛」。
 * 环境变量一律经 `KernelEnv.withSnapshot` 注入，不读写真实进程环境。
 *
 * 本文件共用一个测试实例，每个用例都用互不相同的明文/密文，避免用例间串味；淘汰用例
 * 用 129 条新键把上限（128）顶破。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const holder = vi.hoisted(() => ({ spawnSync: vi.fn() }));

vi.mock('node:child_process', () => ({ spawnSync: holder.spawnSync }));

import { Dpapi } from '../../../../src/kernel/config/dpapi.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const dpapi = new Dpapi();

/** 造一次成功的 fake spawn。 */
const spawnOk = (stdout: string): void => {
  holder.spawnSync.mockReturnValue({ status: 0, stdout, stderr: '', error: undefined });
};

afterEach(() => {
  vi.restoreAllMocks();
  holder.spawnSync.mockReset();
});

test('available：如实反映当前平台（不缓存、不猜测）', () => {
  assert.equal(dpapi.available(), process.platform === 'win32');
});

test('run：环境里没有任何 PSMODULEPATH 时按空串归一（只留 5.1 模块目录）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  spawnOk('CIPHER');
  KernelEnv.withSnapshot({}, () => {
    dpapi.protect('plaintext-empty-env');
  });
  const call = holder.spawnSync.mock.calls[0] as [string, readonly string[], { readonly env: NodeJS.ProcessEnv }];
  assert.equal(
    call[2].env['PSModulePath'],
    `${String(KernelEnv.withSnapshot({}, () => dpapi.modulePathWithWindowsPowerShellFirst('')))}`,
  );
});

test('非 Windows：available=false 时 protect / unprotect 都如实抛（绝不假装加密）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(false);
  assert.throws(() => dpapi.protect('plaintext-unavailable'), /DPAPI 仅在 Windows 可用/u);
  assert.throws(() => dpapi.unprotect('ciphertext-unavailable'), /DPAPI 仅在 Windows 可用/u);
});

test('protect：走 PowerShell 加密脚本、stdout 去空白，且第二次命中缓存（不重复起进程）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  spawnOk('01000000D08C9DDF\n');
  assert.equal(dpapi.protect('plaintext-cached'), '01000000D08C9DDF');
  assert.equal(holder.spawnSync.mock.calls.length, 1);
  assert.equal(dpapi.protect('plaintext-cached'), '01000000D08C9DDF');
  assert.equal(holder.spawnSync.mock.calls.length, 1, '缓存命中不得再起 PowerShell');

  const [file, args, options] = holder.spawnSync.mock.calls[0] as [string, readonly string[], { readonly input: string }];
  assert.equal(file, 'powershell.exe');
  assert.ok(args.includes('-NoProfile'));
  assert.ok(args.includes('-NonInteractive'));
  assert.equal(options.input, 'plaintext-cached');
});

test('unprotect：走解密脚本、stdout 原样返回（不做 trim），第二次命中缓存', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  spawnOk('recovered-plain');
  assert.equal(dpapi.unprotect('cipher-1'), 'recovered-plain');
  assert.equal(dpapi.unprotect('cipher-1'), 'recovered-plain');
  assert.equal(holder.spawnSync.mock.calls.length, 1);
});

test('run：进程启动错误 ⇒ 抛「启动失败」并带原始消息', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  holder.spawnSync.mockReturnValue({
    status: null,
    stdout: '',
    stderr: '',
    error: new Error('spawn ENOENT'),
  });
  assert.throws(() => dpapi.protect('plaintext-spawn-error'), /DPAPI PowerShell 启动失败: spawn ENOENT/u);
});

test('run：非零退出码带 stderr ⇒ 抛退出码 + stderr 文本', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  holder.spawnSync.mockReturnValue({ status: 2, stdout: '', stderr: ' 密钥格式非法 \n', error: undefined });
  assert.throws(
    () => dpapi.protect('plaintext-exit-error'),
    /DPAPI PowerShell 退出码 2: 密钥格式非法/u,
  );
});

test('run：非零退出码无 stderr ⇒ 只报退出码', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  holder.spawnSync.mockReturnValue({ status: 3, stdout: '', stderr: '', error: undefined });
  assert.throws(() => dpapi.protect('plaintext-exit-no-stderr'), /DPAPI PowerShell 退出码 3$/u);
});

test('缓存有界：条目达上限后淘汰最早一条（129 条新键 ⇒ 首条被逐出）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  spawnOk('CIPHER');
  const total = 129;
  for (let index = 0; index < total; index += 1) {
    dpapi.protect(`plaintext-evict-${String(index)}`);
  }
  assert.equal(holder.spawnSync.mock.calls.length, total);
  // 首条已被淘汰 ⇒ 再取要重新起进程。
  dpapi.protect('plaintext-evict-0');
  assert.equal(holder.spawnSync.mock.calls.length, total + 1);
  // 末尾条目仍在缓存 ⇒ 不追加调用。
  dpapi.protect(`plaintext-evict-${String(total - 1)}`);
  assert.equal(holder.spawnSync.mock.calls.length, total + 1);
});

test('modulePathWithWindowsPowerShellFirst：5.1 模块目录置首、大小写不敏感去重、空段剔除', () => {
  const result = dpapi.modulePathWithWindowsPowerShellFirst(
    'C:\\Custom;D:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules;  ;E:\\Other',
    'D:\\Win',
  );
  assert.equal(
    result,
    'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules;C:\\Custom;E:\\Other',
  );
});

test('modulePathWithWindowsPowerShellFirst：systemRoot 缺省从 KernelEnv 注入取值（SystemRoot → windir → C:\\Windows）', () => {
  const withSystemRoot = KernelEnv.withSnapshot({ SystemRoot: 'F:\\Sys' }, () =>
    dpapi.modulePathWithWindowsPowerShellFirst(''),
  );
  assert.equal(withSystemRoot, 'F:\\Sys\\System32\\WindowsPowerShell\\v1.0\\Modules');

  const withWindir = KernelEnv.withSnapshot({ windir: 'G:\\Win' }, () =>
    dpapi.modulePathWithWindowsPowerShellFirst(''),
  );
  assert.equal(withWindir, 'G:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules');

  const withNothing = KernelEnv.withSnapshot({}, () => dpapi.modulePathWithWindowsPowerShellFirst(''));
  assert.equal(withNothing, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules');
});

test('run：子进程环境把 PSMODULEPATH 归一为单个 PSModulePath（大小写去重生效）', () => {
  vi.spyOn(dpapi, 'available').mockReturnValue(true);
  spawnOk('CIPHER');
  KernelEnv.withSnapshot(
    { SystemRoot: 'C:\\Win', PSMODULEPATH: 'C:\\PS7\\Modules', Path: 'C:\\bin' },
    () => {
      dpapi.protect('plaintext-env-normalize');
    },
  );
  const call = holder.spawnSync.mock.calls[0] as [string, readonly string[], { readonly env: NodeJS.ProcessEnv }];
  const env = call[2].env;
  const modulePathKeys = Object.keys(env).filter((key) => key.toLowerCase() === 'psmodulepath');
  assert.deepEqual(modulePathKeys, ['PSModulePath'], '不得同时留下 PSMODULEPATH 与 PSModulePath');
  assert.equal(
    env['PSModulePath'],
    'C:\\Win\\System32\\WindowsPowerShell\\v1.0\\Modules;C:\\PS7\\Modules',
  );
  assert.equal(env['Path'], 'C:\\bin', '其它环境变量原样保留');
});

test('同一明文只在当前配置读写实例内命中缓存', () => {
  const first = new Dpapi(holder.spawnSync, () => ({}), 'win32');
  const second = new Dpapi(holder.spawnSync, () => ({}), 'win32');
  spawnOk('first');
  assert.equal(first.protect('shared-input'), 'first');
  spawnOk('second');
  assert.equal(second.protect('shared-input'), 'second');
  assert.equal(first.protect('shared-input'), 'first');
  assert.equal(holder.spawnSync.mock.calls.length, 2);
});
