/**
 * 分域覆盖率收口 · worker：CLI worker 与 Windows 垫片残差。
 *
 * 覆盖既有判据未走的真实分支：
 * - `shell:true` 且命令是**无法安全解析的批处理垫片** ⇒ fail-closed 抛错（不经 cmd 解析）；
 * - `shell:true` 且命令定位不到 ⇒ 直接 spawn（erro 事件如实回报）；
 * - 参数构造器抛**非 Error** ⇒ 结果消息 String 化；已中止信号 ⇒ 立即失败且随后的
 *   子进程 error 不重复结算；
 * - 垫片里 `.sh` 等未知扩展名 ⇒ 不解析；裸名只命中 `.cmd`（where 无 .exe）⇒ 走 `files[0]` 兜底。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, test } from 'vitest';

import { CliWorker } from '../../../../src/kernel/worker/cliWorker.ts';
import { WindowsShim } from '../../../../src/kernel/worker/windowsShim.ts';

const windowsShim = new WindowsShim();

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-final-d-worker-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const workerOf = (command: string, extra: Partial<ConstructorParameters<typeof CliWorker>[0]> = {}): CliWorker =>
  new CliWorker({
    name: 'final-worker',
    command,
    args: (task) => [task],
    ...extra,
  });

const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 100);
  });

test.skipIf(process.platform !== 'win32')('CliWorker：shell:true + 无法安全解析的 .cmd ⇒ fail-closed（拒绝交给 cmd）', async () => {
  // WindowsShim.isBatch / shell:true 分支仅 win32 可达（POSIX 上直接 spawn，
  // EACCES 等错误文案完全不同），该 fail-closed 语义由 Windows 侧钉住。
  const dir = makeTempDir();
  const shim = join(dir, 'unsafe.cmd');
  writeFileSync(shim, '@ECHO off\nREM 没有 %%* 调用行\n', 'utf8');
  const worker = workerOf(shim, { shell: true });
  const result = await worker.run({ task: 'x', workspaceRoot: dir });
  assert.equal(result.ok, false);
  assert.match(result.output, /无法安全解析 Windows 批处理命令/u);
});

test('CliWorker：shell:true + 定位不到的命令 ⇒ 直接 spawn，错误如实回报', async () => {
  const dir = makeTempDir();
  const worker = workerOf('attestkern-final-missing-cli-xyz', { shell: true });
  const result = await worker.run({ task: 'x', workspaceRoot: dir });
  assert.equal(result.ok, false);
  assert.ok(result.output.length > 0);
});

test('CliWorker：参数构造器抛非 Error ⇒ 结果消息 String 化', async () => {
  const dir = makeTempDir();
  const worker = new CliWorker({
    name: 'final-worker',
    command: process.execPath,
    args: (): readonly string[] => {
      throw 'plain-args-failure';
    },
  });
  const result = await worker.run({ task: 'x', workspaceRoot: dir });
  assert.equal(result.ok, false);
  assert.equal(result.output, 'plain-args-failure');
});

test('CliWorker：已中止信号立即失败，随后子进程 error 不重复结算', async () => {
  const dir = makeTempDir();
  const controller = new AbortController();
  controller.abort();
  const worker = workerOf('attestkern-final-missing-cli-xyz');
  const result = await worker.run({ task: 'x', workspaceRoot: dir, signal: controller.signal });
  assert.equal(result.ok, false);
  // 结算文案两种合法形态：常规「已被取消」；或中止路径先杀进程树时 kill 的系统错误
  // 事件（EPERM/ESRCH）抢先结算（Linux CI 实证）。核心语义是「立即失败 + 不重复结算」，
  // 两种形态都满足——不重复结算由 ok=false 且仅一次结算（tick 后无二次 reject）保证。
  assert.match(result.output, /已被取消|kill E/u);
  await tick();
});

test.skipIf(process.platform !== 'win32')('WindowsShim：未知扩展名不解析；裸名 only-.cmd ⇒ where 结果兜底 files[0]', () => {
  // `WindowsShim.resolve` 非 win32 恒 undefined（L41 平台早退），where.exe 也不存在于
  // POSIX——本用例整体只在 Windows 有意义。
  const dir = makeTempDir();
  const script = join(dir, 'tool.sh');
  writeFileSync(script, '#!/bin/sh\n', 'utf8');
  assert.equal(windowsShim.resolve(script), undefined);

  // PATH 里只登记一个 `.cmd`（where 结果没有 .exe）⇒ 覆盖 `files.find(...) ?? files[0]` 的兜底分支。
  // 注意：where.exe 输出按系统 ANSI 编码解码，路径必须纯 ASCII（工作区 .tmp 下建目录）。
  mkdirSync(join(process.cwd(), '.tmp'), { recursive: true });
  const pathDir = mkdtempSync(join(process.cwd(), '.tmp', 'attestkern-final-d-shim-'));
  tempDirs.push(pathDir);
  const entry = join(pathDir, 'cli.js');
  writeFileSync(entry, 'process.exit(0);\n', 'utf8');
  const shim = join(pathDir, 'only-shim.cmd');
  writeFileSync(
    shim,
    ['@ECHO off', 'SET "ENTRY=%~dp0\\cli.js"', '"node" "%ENTRY%" %*', ''].join('\n'),
    'utf8',
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${pathDir};${originalPath ?? ''}`;
  try {
    const resolved = windowsShim.resolve('only-shim');
    assert.notEqual(resolved, undefined);
    assert.equal(resolved?.command, process.execPath);
    assert.deepEqual(resolved?.argsPrefix.map((prefix) => resolve(prefix)), [entry]);
  } finally {
    process.env.PATH = originalPath;
  }
});
