/**
 * 路径边界的**真实**语义（2026-11-08 审计 P1：三份手写路径包含实现收敛）。
 *
 * 缺陷回顾：`PathBoundary` 只做词法判定（`resolve` + `relative`），`WorkspaceGuard` 才做
 * realpath 逃逸判定，`ContainerSandbox.isInsideWorkspace` 又是第三份（词法 + 小写前缀）。
 * 于是「工作区内软链 / junction 指向工作区外」在 OS 沙箱的门禁层被放行，只剩文件工具自己的
 * `WorkspaceGuard` 兜底。本判据钉三件事：
 *  1. `PathBoundary` 判软链逃逸为区外（真实路径语义）；
 *  2. 至少两个沙箱后端的 `check({kind:'file_write'})` 同样判区外（后端不再各自弱一层）；
 *  3. 兄弟前缀 / `..foo` / Windows 大小写三类边界的判定不变或修正。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PathBoundary } from '../../src/kernel/adapters/sandbox/pathBoundary.ts';
import { ContainerSandbox } from '../../src/kernel/adapters/sandbox/containerSandbox.ts';
import { LinuxBwrapSandbox } from '../../src/kernel/adapters/sandbox/linuxBwrapSandbox.ts';
import { LinuxUnshareSandbox } from '../../src/kernel/adapters/sandbox/linuxUnshareSandbox.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

/** 逃逸夹具：工作区内一个指向「工作区外目录」的软链（Windows 用 junction，免管理员权限）。 */
interface EscapeFixture {
  /** 工作区根（真实存在）。 */
  readonly workspace: string;
  /** 工作区外的目录（真实存在）。 */
  readonly outside: string;
  /** 工作区内的软链，真实指向 `outside`。 */
  readonly link: string;
  /** 经软链的工作区外路径。 */
  readonly escaped: string;
}

/** 建夹具并在用例结束后整体删除（软链先删，避免递归删除跟随到区外）。 */
const withEscapeFixture = async (run: (fixture: EscapeFixture) => Promise<void>): Promise<void> => {
  const base = mkdtempSync(join(tmpdir(), 'attestkern-pathboundary-'));
  const workspace = join(base, 'proj');
  const outside = join(base, 'outside');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const link = join(workspace, 'link-outside');
  symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await run({ workspace, outside, link, escaped: join(link, 'pwn.txt') });
  } finally {
    rmSync(link, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
};

/**
 * 测试缝：把后端探测缓存置为「可用」。
 *
 * OS 级后端在无对应二进制的机器上必然先 fail-closed（`category: 'os'`），那样断言的只是
 * 「不可用即拒」，测不到门禁层的路径语义。这里只替换探测缓存，门禁层逻辑保持生产实现。
 * @param sandbox 待强制的后端实例（其 `probe` 字段为私有探测缓存）。
 * @returns 同一个实例（已置为可用）。
 */
const withForcedProbe = <T extends SandboxPort>(sandbox: T): T => {
  (sandbox as unknown as { probe?: boolean }).probe = true;
  return sandbox;
};

test('PathBoundary：工作区内软链指向工作区外 ⇒ 区外（真实路径语义）', async () => {
  await withEscapeFixture(async ({ workspace, escaped }) => {
    assert.equal(
      PathBoundary.contains(workspace, escaped),
      false,
      '软链逃逸必须判区外（词法层会误判为区内）',
    );
    assert.equal(PathBoundary.contains(workspace, join(workspace, 'ok.txt')), true);
  });
});

test('PathBoundary：兄弟目录前缀 / `..` 越界 / `..foo` 子项', () => {
  const workspace = join('home', 'u', 'proj');
  assert.equal(PathBoundary.contains(workspace, join('home', 'u', 'proj-evil', 'x')), false);
  assert.equal(PathBoundary.contains(workspace, join(workspace, '..', 'other', 'x')), false);
  // 字面名为 `..foo` 的**合法子项**：旧实现 `rel.startsWith('..')` 误拒，`base + sep` 前缀比较修正。
  assert.equal(PathBoundary.contains(workspace, join(workspace, '..foo', 'a.txt')), true);
});

test('PathBoundary：Windows 大小写变体判区内（仅 win32 断言）', () => {
  if (process.platform !== 'win32') {
    return;
  }
  const workspace = join(tmpdir(), 'attestkern-pathboundary-case', 'proj');
  const target = join(workspace, 'sub', 'a.txt');
  assert.equal(PathBoundary.contains(workspace.toUpperCase(), target.toUpperCase()), true);
  assert.equal(PathBoundary.contains(workspace, target.toUpperCase()), true);
});

test('沙箱后端：软链逃逸的目标在 file_write 门禁层即被拒（后端不再弱一层）', async () => {
  await withEscapeFixture(async ({ workspace, escaped }) => {
    const sandboxes: readonly SandboxPort[] = [
      // 容器后端可注入可用性 ⇒ 任何平台都能真实跑到门禁层。
      new ContainerSandbox({ workspaceRoot: workspace, available: true }),
      withForcedProbe(new LinuxBwrapSandbox(workspace)),
      withForcedProbe(new LinuxUnshareSandbox(workspace)),
    ];
    assert.ok(sandboxes.length >= 2, '至少两个后端必须被真实驱动');
    for (const sandbox of sandboxes) {
      const denied = await sandbox.check({ kind: 'file_write', target: escaped });
      if (denied.allowed) {
        assert.fail(`${sandbox.name} 必须拒绝软链逃逸写：${escaped}`);
      }
      assert.equal(denied.category, 'path', `${sandbox.name} 应归 path 类别`);
      const allowed = await sandbox.check({
        kind: 'file_write',
        target: join(workspace, 'ok.txt'),
      });
      assert.equal(allowed.allowed, true, `${sandbox.name} 不得误伤工作区内写`);
    }
  });
});

test('ContainerSandbox.workdirFor：越界 cwd 拒绝、区内 cwd 映射到 /workspace', async () => {
  await withEscapeFixture(async ({ workspace, outside, link }) => {
    mkdirSync(join(workspace, 'sub'), { recursive: true });
    assert.equal(ContainerSandbox.workdirFor(workspace, join(workspace, 'sub')), '/workspace/sub');
    assert.throws(
      () => ContainerSandbox.workdirFor(workspace, outside),
      /不在 workspace/u,
      '工作区外 cwd 必须 fail-closed',
    );
    assert.throws(
      () => ContainerSandbox.workdirFor(workspace, link),
      /不在 workspace/u,
      '软链逃逸到工作区外的 cwd 也必须拒绝（容器内无此挂载）',
    );
  });
});
