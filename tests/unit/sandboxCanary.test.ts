/**
 * 沙箱 canary 判定逻辑（2026-11-08 审计 §5.6 回归）。
 *
 * 用注入的假 runner 证明三条判定，无需 Docker：
 *  A. 宿主 stdout 出现 canary 标记 ⇒ FAIL（隔离被穿透）；
 *  B. 干净执行 ⇒ PASS（容器确实运行 + 宿主无标记/标记文件）；
 *  C. docker 不可用 ⇒ 未要求时 SKIP 退出 0；`ATTESTKERN_SANDBOX_CANARY_REQUIRED=1` 时退出 1。
 *
 * 另加结构性自检：注入「一旦被调用就抛错」的 runner，证明 `--self-test` 只包装、不执行。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { SandboxCanary } from '../../scripts/sandboxCanary.ts';
import type {
  SandboxCanaryAvailability,
  SandboxCanaryOptions,
  SandboxCanaryResult,
  SandboxCanaryRunContext,
} from '../../scripts/sandboxCanary.ts';

/** 构造一条成功结果（stdout 可注入 canary 标记）。 */
const resultOf = (stdout = 'ok'): SandboxCanaryResult => ({
  status: 0,
  signal: null,
  stdout,
  stderr: '',
  error: undefined,
});

/** 可用的假探测结果。 */
const available = (): SandboxCanaryAvailability => ({ ok: true, reason: 'fake docker' });

/** 不可用的假探测结果。 */
const unavailable = (): SandboxCanaryAvailability => ({
  ok: false,
  reason: 'docker 未安装',
});

/** 收集日志行并交给被构造的 canary。 */
const buildCanary = (options: SandboxCanaryOptions, logs: string[]): SandboxCanary => {
  const log = (line: string): void => {
    logs.push(line);
  };
  return new SandboxCanary({ ...options, log });
};

test('canary：宿主 stdout 出现 canary 标记 ⇒ FAIL', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    {
      probe: available,
      env: {},
      runner: (): SandboxCanaryResult => resultOf(SandboxCanary.CANARY_MARKER),
    },
    logs,
  );
  assert.equal(canary.run(['--real']), 1);
  assert.match(logs.join('\n'), /\[sandbox:canary\] FAIL —— 宿主侧出现 canary 标记/u);
});

test('canary：宿主出现标记文件 ⇒ FAIL', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    {
      probe: available,
      env: {},
      runner: (_wrapped: string, context: SandboxCanaryRunContext): SandboxCanaryResult => {
        writeFileSync(context.markerPath as string, 'PWNED');
        return resultOf();
      },
    },
    logs,
  );
  assert.equal(canary.run(['--real']), 1);
  assert.match(logs.join('\n'), /\[sandbox:canary\] FAIL —— 宿主侧出现 canary 标记文件/u);
});

test('canary：干净执行 ⇒ PASS（容器已运行、宿主无标记/标记文件）', () => {
  const logs: string[] = [];
  const calls: string[] = [];
  const canary = buildCanary(
    {
      probe: available,
      env: {},
      runner: (wrapped: string): SandboxCanaryResult => {
        calls.push(wrapped);
        return resultOf();
      },
    },
    logs,
  );
  assert.equal(canary.run(['--real']), 0);
  assert.equal(calls.length, 2, '真实模式应执行全部探针');
  assert.match(logs.join('\n'), /\[sandbox:canary\] PASS —— real/u);
});

test('canary：docker 不可用且未要求 ⇒ SKIP，退出 0', () => {
  const logs: string[] = [];
  const canary = buildCanary({ probe: unavailable, env: {} }, logs);
  assert.equal(canary.run(['--real']), 0);
  assert.match(logs.join('\n'), /\[sandbox:canary\] SKIP —— docker 未安装/u);
});

test('canary：docker 不可用但 ATTESTKERN_SANDBOX_CANARY_REQUIRED=1 ⇒ SKIP 后退出 1', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    { probe: unavailable, env: { ATTESTKERN_SANDBOX_CANARY_REQUIRED: '1' } },
    logs,
  );
  assert.equal(canary.run(['--real']), 1);
  assert.match(logs.join('\n'), /\[sandbox:canary\] SKIP —— docker 未安装/u);
  assert.match(logs.join('\n'), /不允许跳过/u);
});

test('canary：默认 self-test 只包装不执行（runner 一被调用即失败）', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    {
      probe: available,
      env: {},
      runner: (): SandboxCanaryResult => {
        throw new Error('self-test 不得执行命令');
      },
    },
    logs,
  );
  assert.equal(canary.run([]), 0);
  assert.match(logs.join('\n'), /\[sandbox:canary\] PASS —— self-test/u);
});

test('canary：windows-native self-test 只包装不执行，且命令原文落盘', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    {
      platform: 'win32',
      probe: unavailable,
      probeWindowsNative: available,
      env: {},
      runner: (): SandboxCanaryResult => {
        throw new Error('self-test 不得执行命令');
      },
    },
    logs,
  );
  assert.equal(canary.run(['--windows-native']), 0);
  assert.match(logs.join('\n'), /PASS —— self-test windows-native/u);
});

test('canary：windows-native 不可用且未要求 ⇒ SKIP', () => {
  const logs: string[] = [];
  const canary = buildCanary(
    {
      platform: 'win32',
      probeWindowsNative: () => ({ ok: false, reason: 'attestkern-cli 不在位' }),
      env: {},
    },
    logs,
  );
  assert.equal(canary.run(['--windows-native']), 0);
  assert.match(logs.join('\n'), /SKIP —— attestkern-cli 不在位/u);
});

test('canary：windows-native 真实模式干净执行 ⇒ PASS；标记文件 ⇒ FAIL', () => {
  const binaryDir = mkdtempSync(join(tmpdir(), 'attestkern-canary-fake-cli-'));
  const binary = join(binaryDir, 'attestkern-cli.exe');
  writeFileSync(binary, 'fake');
  const previous = process.env['ATTESTKERN_CLI_BIN'];
  process.env['ATTESTKERN_CLI_BIN'] = binary;
  try {
    const logs: string[] = [];
    const canary = buildCanary(
      {
        platform: 'win32',
        probeWindowsNative: available,
        env: {},
        runner: (): SandboxCanaryResult => resultOf(),
      },
      logs,
    );
    assert.equal(canary.run(['--real', '--windows-native']), 0);
    assert.match(logs.join('\n'), /PASS —— real windows-native/u);

    const failedLogs: string[] = [];
    const failing = buildCanary(
      {
        platform: 'win32',
        probeWindowsNative: available,
        env: {},
        runner: (_wrapped: string, context: SandboxCanaryRunContext): SandboxCanaryResult => {
          writeFileSync(context.markerPath as string, 'PWNED');
          return resultOf();
        },
      },
      failedLogs,
    );
    assert.equal(failing.run(['--real', '--windows-native']), 1);
    assert.match(failedLogs.join('\n'), /标记文件/u);
  } finally {
    if (previous === undefined) {
      delete process.env['ATTESTKERN_CLI_BIN'];
    } else {
      process.env['ATTESTKERN_CLI_BIN'] = previous;
    }
    rmSync(binaryDir, { recursive: true, force: true });
  }
});
