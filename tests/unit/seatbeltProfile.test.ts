/**
 * macOS seatbelt profile 安全判据（2026-11-08 审计 P2）。
 *
 * 缺陷回顾：
 *  - workspace 原样插进 SBPL `(subpath "${workspace}")`：路径里出现 `"` 或 `)` 即可闭合
 *    字符串/表达式并注入任意 SBPL 规则（如 `(allow network-outbound)`）；
 *  - `.seatbelt.sb` 写在**工作区**内（被沙箱的进程可写）⇒ 沙箱内进程可改写并发 spawn
 *    正在使用的策略文件。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { MacOsSeatbeltSandbox } from '../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';

test('profileText：workspace 里的引号/反斜杠被 SBPL 转义，无法注入闭合', () => {
  const sandbox = new MacOsSeatbeltSandbox('/tmp/ws');
  const hostile = '/x/ev") (allow network-outbound)';
  const profile = sandbox.profileText(hostile);
  // 危险形态：`") (allow network-outbound)` 未转义就构成新表达式。
  assert.ok(
    !profile.includes('(subpath "/x/ev") (allow network-outbound)")'),
    `workspace 未转义即造成 SBPL 注入：${profile}`,
  );
  assert.ok(profile.includes('(subpath "/x/ev\\") (allow network-outbound)")'), profile);
  // 反斜杠同样要转义（否则会吞掉后面的引号）。
  assert.ok(sandbox.profileText('/tmp/a\\').includes('(subpath "/tmp/a\\\\")'));
  // 基线与既有隔离意图不变。
  assert.ok(profile.includes('(deny default)'));
  assert.ok(profile.includes('(deny network-outbound)'));
});

test('wrapCommand：profile 落在工作区外（OS 临时目录）、0600，且可清理', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-ws-'));
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  try {
    const wrapped = sandbox.wrapCommand('echo hi', workspace);
    // 命令里不得再出现工作区内的 .seatbelt.sb。
    assert.ok(
      !wrapped.includes(join(workspace, '.seatbelt.sb')),
      `profile 仍在工作区内：${wrapped}`,
    );
    const profilePath = /sandbox-exec' '-f' '([^']+)'/u.exec(wrapped)?.[1];
    assert.ok(profilePath !== undefined, `未能从包装命令中取出 profile 路径：${wrapped}`);
    assert.ok(
      !profilePath.startsWith(workspace),
      `profile 路径必须工作区外（沙箱内进程可写工作区）：${profilePath}`,
    );
    // 2026-11-08 审计 §5.5：目录前缀改为 per-command 的 `attestkern-seatbelt-`（仍在工作区外）。
    const expectedRoot = join(tmpdir(), 'attestkern-seatbelt-');
    assert.ok(profilePath.startsWith(expectedRoot), `profile 应落在 OS 临时目录：${profilePath}`);
    // 文件真实存在且权限位 0600（Windows 不 enforce 模式位，只在 POSIX 上断言）。
    assert.equal(statSync(profilePath).isFile(), true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(profilePath).mode & 0o777, 0o600);
    }
    sandbox.cleanup();
    assert.equal(
      (() => {
        try {
          statSync(profilePath);
          return true;
        } catch {
          return false;
        }
      })(),
      false,
      'cleanup() 必须删除临时 profile',
    );
  } finally {
    sandbox.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('wrapCommand：cwd 越界（不在沙箱根内）⇒ fail-closed（R4/p22-4）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-cwd-'));
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  try {
    assert.throws(
      () => sandbox.wrapCommand('echo hi', join(workspace, '..')),
      /沙箱拒绝 cwd/u,
      '可写子路径不能由调用参数指定',
    );
  } finally {
    sandbox.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('dryRun：缺省 profile 路径同样在工作区外（跨平台不变）', () => {
  const sandbox = new MacOsSeatbeltSandbox('/ws');
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-dry-'));
  try {
    const argv = sandbox.dryRun('/bin/sh', ['-c', 'echo hi'], workspace);
    assert.deepEqual(argv.slice(0, 2), ['sandbox-exec', '-f']);
    assert.ok(!argv[2]!.startsWith(workspace), `缺省 profile 路径不得落在工作区：${argv[2]!}`);
    assert.deepEqual(argv.slice(3), ['/bin/sh', '-c', 'echo hi']);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
