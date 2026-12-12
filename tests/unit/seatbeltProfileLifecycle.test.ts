/**
 * macOS seatbelt profile 生命周期（2026-11-08 审计 §5.5 回归）。
 *
 * 缺陷回顾：旧实现每个**实例**只写一个 profile 文件，并发 `wrapCommand` 共享同一路径——
 * 后一次写入会改变先一次已 spawn 进程读到的策略（跨命令改写窗口）。现在每条命令一个
 * `mkdtempSync` 唯一目录 + `profile.sb`（0600），并在 cleanup/退出时成组删除；构造期
 * best-effort 清扫超过 1 小时的 `attestkern-seatbelt-*` 残留目录。
 *
 * 断言分三组：
 *  A. 两次 wrapCommand ⇒ 不同 profile 路径（目录也不同），两份文件都存在且 0600；
 *  B. 每份 profile 都含正确转义的 workspace 子路径；
 *  C. cleanup 删除本实例创建的全部 profile；构造期清扫陈旧目录但保留新目录。
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';

import { MacOsSeatbeltSandbox } from '../../src/kernel/adapters/sandbox/macosSeatbeltSandbox.ts';

/** 从包装命令中取出 sandbox-exec 实际读取的 profile 路径。 */
const profilePathOf = (
  sandbox: MacOsSeatbeltSandbox,
  command: string,
  workspace: string,
): string => {
  const wrapped = sandbox.wrapCommand(command, workspace);
  const profilePath = /sandbox-exec' '-f' '([^']+)'/u.exec(wrapped)?.[1];
  assert.ok(profilePath !== undefined, `未能从包装命令中取出 profile 路径：${wrapped}`);
  return profilePath;
};

test('每条命令一个唯一 profile：路径不同、文件存在、POSIX 下 0600', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-lc-ws-'));
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  try {
    const first = profilePathOf(sandbox, 'echo one', workspace);
    const second = profilePathOf(sandbox, 'echo two', workspace);
    assert.notEqual(first, second, '并发命令不得共享同一 profile 路径');
    assert.notEqual(dirname(first), dirname(second), '每条命令必须有独立临时目录');
    for (const profilePath of [first, second]) {
      assert.equal(existsSync(profilePath), true, `profile 应真实落盘：${profilePath}`);
      assert.equal(statSync(profilePath).isFile(), true);
      if (process.platform !== 'win32') {
        assert.equal(statSync(profilePath).mode & 0o777, 0o600, `profile 必须 0600：${profilePath}`);
      }
    }
    // 两份 profile 都写入了 SBPL 转义后的 workspace（隔离意图不因拆分而丢失）。
    for (const profilePath of [first, second]) {
      const profile = readFileSync(profilePath, 'utf8');
      assert.ok(
        profile.includes(`(subpath "${sandbox.escapeSbplString(workspace)}")`),
        `profile 缺少转义后的 workspace：${profile}`,
      );
    }
  } finally {
    sandbox.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('cleanup 删除本实例创建的全部 profile（两次 wrap 都清掉）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-lc-clean-'));
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  try {
    const first = profilePathOf(sandbox, 'echo one', workspace);
    const second = profilePathOf(sandbox, 'echo two', workspace);
    sandbox.cleanup();
    for (const profilePath of [first, second]) {
      assert.equal(existsSync(profilePath), false, `cleanup() 必须删除 profile：${profilePath}`);
      assert.equal(
        existsSync(dirname(profilePath)),
        false,
        `cleanup() 必须删除 profile 目录：${dirname(profilePath)}`,
      );
    }
  } finally {
    sandbox.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('释放：releaseWrappedCommand 命令结束即删本次 profile（同命令两次一并清），dispose 幂等', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-lc-release-'));
  const sandbox = new MacOsSeatbeltSandbox(workspace);
  try {
    const first = profilePathOf(sandbox, 'echo one', workspace);
    const second = profilePathOf(sandbox, 'echo one', workspace);
    sandbox.releaseWrappedCommand('echo one', workspace);
    for (const profilePath of [first, second]) {
      assert.equal(existsSync(profilePath), false, `release 必须删除 profile：${profilePath}`);
    }
    // 幂等：重复释放不抛；dispose 等价 cleanup。
    assert.doesNotThrow(() => sandbox.releaseWrappedCommand('echo one', workspace));
    const third = profilePathOf(sandbox, 'echo two', workspace);
    sandbox.dispose();
    assert.equal(existsSync(third), false, 'dispose 必须删除仍持有的 profile');
  } finally {
    sandbox.cleanup();
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('构造期清扫：超过 1 小时的 attestkern-seatbelt-* 目录被删除，新目录保留', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-lc-sweep-ws-'));
  const staleDirectory = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-stale-'));
  const freshDirectory = mkdtempSync(join(tmpdir(), 'attestkern-seatbelt-fresh-'));
  try {
    // 模拟进程被强杀后残留的 profile 目录（含 0600 profile 文件）。
    writeFileSync(join(staleDirectory, 'profile.sb'), '(version 1)\n', { mode: 0o600 });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(staleDirectory, twoHoursAgo, twoHoursAgo);

    new MacOsSeatbeltSandbox(workspace);

    assert.equal(existsSync(staleDirectory), false, '构造期必须清扫超过阈值的残留目录');
    assert.equal(existsSync(freshDirectory), true, '构造期不得删除未超过阈值的目录');
  } finally {
    rmSync(staleDirectory, { recursive: true, force: true });
    rmSync(freshDirectory, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
});
