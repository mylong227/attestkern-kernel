/**
 * 覆盖补测：`adapters/tool/shell/ptyCapability.ts`（PTY 三级能力判定）。
 *
 * 探测输入全部显式注入（平台 / TTY / `script` 可用 / 查找目录），不依赖真实终端，
 * 也不 spawn 任何进程；`script` 只用临时目录里的同名普通文件表示「存在」。
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { PtyCapability } from '../../../../src/kernel/adapters/tool/shell/ptyCapability.ts';
import type { PtyReport } from '../../../../src/kernel/adapters/tool/shell/ptyCapability/ptyReport.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-pty-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const report = (overrides: Partial<PtyReport>): PtyReport => ({
  mode: 'inherit',
  available: true,
  platform: 'linux',
  hasTty: true,
  scriptAvailable: false,
  reason: 'test',
  ...overrides,
});

test('scriptAvailable：win32 恒 false（不查盘）；类 Unix 按候选目录命中', async () => {
  assert.equal(PtyCapability.scriptAvailable('win32', ['/usr/bin']), false);
  const root = await tempRoot();
  assert.equal(PtyCapability.scriptAvailable('linux', [root]), false);
  await writeFile(join(root, 'script'), '', 'utf8');
  assert.equal(PtyCapability.scriptAvailable('linux', [root]), true);
  // 空目录段跳过；缺目录不影响后续命中的目录。
  assert.equal(PtyCapability.scriptAvailable('linux', ['', join(root, 'missing'), root]), true);
});

test('scriptAvailable：缺省目录 = PATH 各段 + 兜底目录（不抛错）', () => {
  const found = PtyCapability.scriptAvailable('linux');
  assert.equal(typeof found, 'boolean');
  // win32 短路优先于目录探测。
  assert.equal(PtyCapability.scriptAvailable('win32'), false);
});

test('ttyAvailable：stdin 与 stdout 必须同时是 TTY', () => {
  assert.equal(
    PtyCapability.ttyAvailable(),
    process.stdin.isTTY === true && process.stdout.isTTY === true,
  );

  // 注入 TTY 事实（临时改 isTTY 自有属性，结束后恢复）。
  const stdinBefore = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const stdoutBefore = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const setTty = (stream: NodeJS.WriteStream | NodeJS.ReadStream, value: boolean): void => {
    Object.defineProperty(stream, 'isTTY', { value, configurable: true });
  };
  try {
    setTty(process.stdin, false);
    setTty(process.stdout, false);
    assert.equal(PtyCapability.ttyAvailable(), false);

    setTty(process.stdin, true);
    setTty(process.stdout, false);
    assert.equal(PtyCapability.ttyAvailable(), false, '只有 stdin 是 TTY 不算可交互');

    setTty(process.stdin, false);
    setTty(process.stdout, true);
    assert.equal(PtyCapability.ttyAvailable(), false, '只有 stdout 是 TTY 不算可交互');

    setTty(process.stdin, true);
    setTty(process.stdout, true);
    assert.equal(PtyCapability.ttyAvailable(), true);
  } finally {
    if (stdinBefore === undefined) {
      Reflect.deleteProperty(process.stdin, 'isTTY');
    } else {
      Object.defineProperty(process.stdin, 'isTTY', stdinBefore);
    }
    if (stdoutBefore === undefined) {
      Reflect.deleteProperty(process.stdout, 'isTTY');
    } else {
      Object.defineProperty(process.stdout, 'isTTY', stdoutBefore);
    }
  }
});

test('detect：script 可用 ⇒ pty-wrapper（优先级高于 TTY）', () => {
  const result = PtyCapability.detect({ platform: 'linux', hasTty: false, scriptAvailable: true });
  assert.equal(result.mode, 'pty-wrapper');
  assert.equal(result.available, true);
  assert.match(result.reason, /script/);
  assert.deepEqual(
    { platform: result.platform, hasTty: result.hasTty, scriptAvailable: result.scriptAvailable },
    { platform: 'linux', hasTty: false, scriptAvailable: true },
  );
});

test('detect：无 script 但有 TTY ⇒ inherit；win32 与 POSIX 文案不同', () => {
  const win = PtyCapability.detect({ platform: 'win32', hasTty: true, scriptAvailable: false });
  assert.equal(win.mode, 'inherit');
  assert.equal(win.available, true);
  assert.match(win.reason, /Windows 原生无 pseudo-terminal/);
  assert.match(win.reason, /inherit/);

  const posix = PtyCapability.detect({ platform: 'darwin', hasTty: true, scriptAvailable: false });
  assert.equal(posix.mode, 'inherit');
  assert.match(posix.reason, /未找到 `script`/);
});

test('detect：两者皆无 ⇒ unavailable + 分平台的可执行 fail-closed 原因', () => {
  const win = PtyCapability.detect({ platform: 'win32', hasTty: false, scriptAvailable: false });
  assert.equal(win.mode, 'unavailable');
  assert.equal(win.available, false);
  assert.match(win.reason, /fail-closed/);
  assert.match(win.reason, /Windows Terminal/);
  assert.match(win.reason, /shell 工具/);

  const posix = PtyCapability.detect({ platform: 'linux', hasTty: false, scriptAvailable: false });
  assert.equal(posix.mode, 'unavailable');
  assert.match(posix.reason, /fail-closed/);
  assert.match(posix.reason, /util-linux/);
  assert.match(posix.reason, /安装/);
});

test('detect：缺省 probe 走真实进程环境（platform / TTY / script 自动探测）', () => {
  const result = PtyCapability.detect();
  assert.equal(result.platform, process.platform);
  assert.equal(result.hasTty, process.stdin.isTTY === true && process.stdout.isTTY === true);
  assert.equal(typeof result.scriptAvailable, 'boolean');
  assert.equal(result.available, result.mode !== 'unavailable');
});

test('detect：probe.searchDirs 透传给 script 探测（目录里有 script 即 pty-wrapper）', async () => {
  const root = await tempRoot();
  await mkdir(join(root, 'bin'), { recursive: true });
  await writeFile(join(root, 'bin', 'script'), '', 'utf8');
  const result = PtyCapability.detect({ platform: 'linux', hasTty: false, searchDirs: [join(root, 'bin')] });
  assert.equal(result.mode, 'pty-wrapper');
  assert.equal(result.scriptAvailable, true);
});

test('argvOf：unavailable ⇒ null（绝不退化成管道 argv）', () => {
  assert.equal(PtyCapability.argvOf('echo hi', report({ mode: 'unavailable', available: false })), null);
});

test('argvOf：pty-wrapper ⇒ GNU script 包装；inherit ⇒ 解释器 -c 直通', () => {
  const wrapped = PtyCapability.argvOf('echo hi', report({ mode: 'pty-wrapper' }), '/bin/bash');
  assert.deepEqual(wrapped, {
    bin: 'script',
    args: ['-qec', `/bin/bash -c 'echo hi'`, '/dev/null'],
  });

  const inherit = PtyCapability.argvOf('echo hi', report({ mode: 'inherit' }), '/bin/bash');
  assert.deepEqual(inherit, { bin: '/bin/bash', args: ['-c', 'echo hi'] });

  // Windows cmd 形态：命令整体再包一层引号。
  const win = PtyCapability.argvOf('echo hi', report({ mode: 'inherit', platform: 'win32' }), 'cmd.exe');
  assert.deepEqual(win, { bin: 'cmd.exe', args: ['/d', '/s', '/c', '"echo hi"'] });

  // 缺省 shell 由 ShellInvocation.path() 派生（不显式传入）。
  const defaults = PtyCapability.argvOf('true', report({ mode: 'inherit' }));
  assert.ok(defaults !== null);
  assert.equal(defaults.bin.length > 0, true);
});
