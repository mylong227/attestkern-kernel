/**
 * `WindowsShim` 判据（R27 应用侧收编轮）：把 npm `.cmd` 垫片还原为 `node <entry.js>`。
 *
 * 本文件全部用**真实文件**（临时目录里写 `.cmd` / `.js`）判真伪：解析器的输入就是垫片文本，
 * 桩掉 `readFileSync` / `existsSync` 等于把「能不能认出可证明的形态」这一核心判据桩掉。
 * 非 Windows 上 `resolve` / `isBatch` 恒为 undefined / false——相关用例按平台跳过。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { test } from 'vitest';

import { WindowsShim } from '../../src/kernel/worker/windowsShim.ts';

const windowsShim = new WindowsShim();

const IS_WINDOWS = process.platform === 'win32';

/** 建一个临时目录。 */
const makeDir = (): string => mkdtempSync(join(tmpdir(), 'attestkern-windows-shim-'));

test('WindowsShim：非 Windows 平台一律不解析', () => {
  if (!IS_WINDOWS) {
    assert.equal(windowsShim.resolve('whatever.cmd'), undefined);
    assert.equal(windowsShim.isBatch('whatever.cmd'), false);
  }
  // Windows 上「定位不到」同样不解析（另一条输入路径，同一 fail-closed 结论）。
  assert.equal(windowsShim.resolve('whatever.cmd'), undefined);
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：原生可执行文件直接返回自身（零前置参数）', () => {
  const resolved = windowsShim.resolve(process.execPath);
  assert.deepEqual(resolved, { command: resolve(process.execPath), argsPrefix: [] });
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：定位不到的裸名返回 undefined，且失败结果被缓存', () => {
  const command = 'attestkern-shim-not-a-real-command-xyz';
  assert.equal(windowsShim.resolve(command), undefined);
  // 第二次命中缓存里的 null 分支（不再起 where.exe）——结果必须一致。
  assert.equal(windowsShim.resolve(command), undefined);
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：isBatch 只认 .cmd / .bat，不认宿主可执行与未知路径', () => {
  const dir = makeDir();
  try {
    const cmd = join(dir, 'tool.cmd');
    const bat = join(dir, 'tool.bat');
    const exe = join(dir, 'tool.exe');
    const script = join(dir, 'tool.js');
    for (const file of [cmd, bat, exe, script]) writeFileSync(file, '', 'utf8');
    assert.equal(windowsShim.isBatch(cmd), true);
    assert.equal(windowsShim.isBatch(bat), true);
    assert.equal(windowsShim.isBatch(exe), false);
    assert.equal(windowsShim.isBatch(script), false);
    assert.equal(windowsShim.isBatch(join(dir, 'absent.cmd')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('不同实例独立定位命令，非 Windows 环境不运行 where.exe', () => {
  const host = { platform: 'linux' as const, execPath: process.execPath };
  const resolver = new WindowsShim(undefined, undefined, host);
  assert.equal(resolver.resolve('tool.cmd'), undefined);
  assert.equal(resolver.isBatch('tool.cmd'), false);
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：SET + 末行 %* 的垫片解析出 node + JS 入口', () => {
  const dir = makeDir();
  try {
    const entry = join(dir, 'cli.js');
    writeFileSync(entry, 'process.exit(0);\n', 'utf8');
    const shim = join(dir, 'cli.cmd');
    writeFileSync(
      shim,
      [
        '@ECHO off',
        'SET "NODE_EXE=%~dp0\\node.exe"',
        'SET "ENTRY=%~dp0\\cli.js"',
        'FOR /f "delims=" %%i IN (\'where node\') DO SET NODE_EXE=%%i',
        '"%NODE_EXE%" "%ENTRY%" %*',
        '',
      ].join('\n'),
      'utf8',
    );
    const resolved = windowsShim.resolve(shim);
    assert.equal(resolved?.command, process.execPath);
    // `%~dp0` 展开保留它自带的尾反斜杠（Windows 容忍重复分隔符），故按路径归一后比对。
    const prefix = resolved?.argsPrefix ?? [];
    assert.equal(prefix.length, 1);
    assert.equal(resolve(prefix[0] ?? ''), entry);
    // 第二次命中成功缓存分支（不再读盘）。
    assert.deepEqual(windowsShim.resolve(shim), resolved);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)(
  'WindowsShim：认不出的垫片返回 undefined（无 %* / 无 JS 入口 / 入口不存在）',
  () => {
    const dir = makeDir();
    try {
      const noCall = join(dir, 'no-call.cmd');
      writeFileSync(noCall, ['@ECHO off', 'SET "ENTRY=%~dp0\\cli.js"', ''].join('\n'), 'utf8');
      assert.equal(windowsShim.resolve(noCall), undefined);

      writeFileSync(join(dir, 'cli.js'), 'process.exit(0);\n', 'utf8');
      const noEntryToken = join(dir, 'no-entry-token.cmd');
      writeFileSync(
        noEntryToken,
        ['@ECHO off', '"%ProgramFiles%\\nodejs\\node.exe" -v %*', ''].join('\n'),
        'utf8',
      );
      assert.equal(windowsShim.resolve(noEntryToken), undefined);

      const missingEntry = join(dir, 'missing-entry.cmd');
      writeFileSync(
        missingEntry,
        ['@ECHO off', '"%ProgramFiles%\\nodejs\\node.exe" "%~dp0\\absent.js" %*', ''].join('\n'),
        'utf8',
      );
      assert.equal(windowsShim.resolve(missingEntry), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：裸名经 where.exe 定位（优先真实 .exe）', () => {
  const resolved = windowsShim.resolve('node');
  assert.notEqual(resolved, undefined);
  assert.equal(extname(resolved?.command ?? '').toLowerCase(), '.exe');
  assert.deepEqual(resolved?.argsPrefix, []);
});

// 条件跳过：仅 Windows 具备 .cmd/.bat 垫片语义。
test.skipIf(!IS_WINDOWS)('WindowsShim：目录形态的 .cmd 读取失败不抛出（fail-closed）', () => {
  const dir = makeDir();
  try {
    // 同名目录：存在性探测通过，但 readFileSync 抛 EISDIR → entryOf 返回 undefined。
    const weird = join(dir, 'weird.cmd');
    mkdirSync(weird);
    assert.equal(windowsShim.resolve(weird), undefined);
    assert.equal(windowsShim.isBatch(weird), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
