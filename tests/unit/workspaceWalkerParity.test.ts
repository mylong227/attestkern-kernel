/**
 * 工作区文件遍历差分等价（R36 文件调研底座）：
 * JS `WorkspaceFileWalker` vs Rust `fs.walk_files`（attestkern_napi call ABI）在确定性 fixture 树上
 * 逐字节一致（含截断子集、忽略目录、隐藏项、深度上限）。原生件不可用时 SKIP（fail-soft，
 * 与 mergeParity 同口径：CI 双平台与装有原生件的机器执行）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'vitest';

import { WorkspaceFileWalker } from '../../src/kernel/util/workspaceFileWalker.ts';
import { NativeKernel } from '../../src/kernel/native/nativeKernel.ts';

/**
 * 遍历选项（WorkspaceWalkOptions 的结构子集）。
 */
interface WalkOptions {
  readonly maxFiles?: number;
  readonly maxDepth?: number;
  readonly includeHidden?: boolean;
  readonly ignoredDirs?: readonly string[];
}

/**
 * 原生侧仍内置、JS 侧已按 CR4 从默认清单移除的目录（2026-12-12 R4/p15-4）。
 *
 * JS 的默认清单不再排除宿主同名源码目录（`third-party/` vendor、`target/` Cargo 脚本目录），
 * 而 Rust `WALKER_IGNORED_DIRS` 仍逐字镜像旧清单。差分测试因此显式把这几项补给 JS 侧——
 * 等价判据验证的是**同一份忽略清单下的遍历行为一致**，而不是「两边默认值必须一样」。
 * 跨批契约：Rust 侧清单需由 native 批次同步（本批不拥有 rust/）。
 */
const NATIVE_ONLY_IGNORES: readonly string[] = [
  'third-party',
  'target',
  'eval-data',
  '.attestkern-worktrees',
];

/** JS 侧补齐原生默认忽略项后的等价选项。 */
const jsCompat = (options: WalkOptions): WalkOptions => ({
  ...options,
  ignoredDirs: [...(options.ignoredDirs ?? []), ...NATIVE_ONLY_IGNORES],
});

/** 物化确定性 fixture 树：常规层级 + 忽略目录 + 隐藏项 +（可建时）符号链接。 */
const materialize = (root: string): void => {
  writeFileSync(join(root, 'readme.md'), 'a\n', 'utf8');
  writeFileSync(join(root, 'src.ts'), 'b\n', 'utf8');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'main.ts'), 'c\n', 'utf8');
  mkdirSync(join(root, 'src', 'deep', 'deeper'), { recursive: true });
  writeFileSync(join(root, 'src', 'deep', 'deeper', 'leaf.ts'), 'd\n', 'utf8');
  for (const ignored of ['node_modules', 'dist', 'third-party', 'target']) {
    mkdirSync(join(root, ignored), { recursive: true });
    writeFileSync(join(root, ignored, 'noise.txt'), 'noise\n', 'utf8');
  }
  mkdirSync(join(root, '.hidden'), { recursive: true });
  writeFileSync(join(root, '.hidden', 'secret.txt'), 'h\n', 'utf8');
  writeFileSync(join(root, '.dotfile'), 'dot\n', 'utf8');
  try {
    symlinkSync(join(root, 'readme.md'), join(root, 'link.md'), 'file');
  } catch {
    // Windows 无符号链接特权：fixture 降级（无链接条目），两侧同样缺失 ⇒ 对等不受影响。
  }
};

describe('工作区文件遍历差分等价（R36）', () => {
  const kernel = new NativeKernel();
  const nativeOk = kernel.available();
  const workspace = mkdtempSync(join(tmpdir(), 'walker-parity-'));
  afterAll(() => {
    try {
      rmSync(workspace, { recursive: true, force: true });
    } catch {
      // 句柄占用时忽略（Windows）。
    }
  });
  materialize(workspace);

  const jsWalk = async (options: WalkOptions): Promise<{ readonly files: readonly string[]; readonly truncated: boolean }> =>
    new WorkspaceFileWalker(workspace, options).list();
  const nativeWalk = (options: WalkOptions): { files: string[]; truncated: boolean } =>
    kernel.walkFiles(workspace, options);

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('全量遍历逐字节一致（含截断标记）', async () => {
    const js = await jsWalk(jsCompat({}));
    const nativeResult = nativeWalk({});
    assert.deepEqual([...js.files], nativeResult.files);
    assert.equal(js.truncated, nativeResult.truncated);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('maxFiles 截断子集逐字节一致', async () => {
    const js = await jsWalk(jsCompat({ maxFiles: 3 }));
    const nativeResult = nativeWalk({ maxFiles: 3 });
    assert.deepEqual([...js.files], nativeResult.files);
    assert.equal(js.truncated, nativeResult.truncated);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('includeHidden 与自定义忽略目录一致', async () => {
    const js = await jsWalk(jsCompat({ includeHidden: true, ignoredDirs: ['src'] }));
    const nativeResult = nativeWalk({ includeHidden: true, ignoredDirs: ['src'] });
    assert.deepEqual([...js.files], nativeResult.files);
    assert.equal(js.truncated, nativeResult.truncated);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('深度上限一致', async () => {
    const js = await jsWalk(jsCompat({ maxDepth: 1 }));
    const nativeResult = nativeWalk({ maxDepth: 1 });
    assert.deepEqual([...js.files], nativeResult.files);
    assert.equal(js.truncated, nativeResult.truncated);
  });

// 条件跳过：原生扩展未构建时只跑 JS 路径。
  test.skipIf(!nativeOk)('真实仓树全量遍历一致（含耗时对照，R36 下沉验收）', async () => {
    // 真实仓树（数千文件）上的正确性对等 + 耗时对照（数字记 CHANGELOG，不进 docs）。
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const jsStart = performance.now();
    const js = await new WorkspaceFileWalker(repoRoot, jsCompat({})).list();
    const jsMs = performance.now() - jsStart;
    const nativeStart = performance.now();
    const nativeResult = kernel.walkFiles(repoRoot, {});
    const nativeMs = performance.now() - nativeStart;
    assert.deepEqual([...js.files], nativeResult.files);
    assert.equal(js.truncated, nativeResult.truncated);
    console.log(`[walker-parity] 仓树 ${String(nativeResult.files.length)} 文件：JS ${String(Math.round(jsMs))}ms vs 原生 ${String(Math.round(nativeMs))}ms`);
  });
});
