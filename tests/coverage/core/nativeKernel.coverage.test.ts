/**
 * 覆盖率补测（域 D / native）：`NativeKernel` 的**真实原生件**路径。
 *
 * 本机 `native/win32-x64/attestkern_napi.node` 可用，故这里走真实 FFI：
 * 加载元数据、workspace 根对账、ping、工具元数据、会话提交/出站 Op、上下文渲染与
 * token 估算、审批裁决、工具执行（成功/被拒/不存在）与 fs 扫描/搜索/遍历、三方合并。
 *
 * 不可用分支与形状兜底由 `nativeKernelUnavailable.coverage.test.ts` 用桩模块覆盖。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, test } from 'vitest';

import { NativeKernel, NativeKernelUnavailableError } from '../../../src/kernel/native/nativeKernel.ts';
import type { NativeDecision } from '../../../src/kernel/native/nativeKernel.ts';

const kernel = new NativeKernel();
const nativeReady = kernel.available();
const workspace = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
const cleanupWorkspace = (): void => {
  // 内核根指回仓库根后再删，避免原生侧句柄占用导致 Windows EPERM。
  try {
    kernel.setWorkspaceRoot(process.cwd());
  } catch {
    // 原生不可用时无所谓。
  }
  try {
    rmSync(workspace, { recursive: true, force: true });
  } catch {
    // 句柄占用时忽略（Windows），临时目录由系统回收。
  }
};
afterAll(cleanupWorkspace);
mkdirSync(join(workspace, 'sub'), { recursive: true });
writeFileSync(join(workspace, 'a.txt'), 'hello', 'utf8');
writeFileSync(join(workspace, 'sub', 'b.ts'), 'export const x = 1;\n', 'utf8');

describe('native 真实件（不可用时 skip）', () => {
  test.skipIf(!nativeReady)('加载元数据：available/failureReason/modulePath/ping 三重验证', () => {
    assert.equal(kernel.available(), true);
    assert.equal(kernel.failureReason(), undefined);
    assert.match(kernel.modulePath(), /attestkern_napi\.node$/u);
    assert.deepEqual(kernel.ping(), { ok: true, pong: true, native: true });
  });

  test.skipIf(!nativeReady)('workspace 根对账：setWorkspaceRoot 后 getRoot 一致', () => {
    kernel.setWorkspaceRoot(workspace);
    // 原生侧 canonicalize 会展开 8.3 短名（CODEXD~1 → CodexData），故按 native realpath 对账。
    assert.equal(kernel.getRoot(), realpathSync.native(workspace));
  });

  test.skipIf(!nativeReady)('工具元数据与审批裁决：已知工具 allow，未知工具 deny', () => {
    const tools = kernel.toolsList();
    assert.ok(Array.isArray(tools));
    assert.ok(tools.length > 0);
    const decision: NativeDecision = kernel.approvalCheck('fs.read_file', { path: 'a.txt' });
    assert.equal(decision.decision, 'allow');
    const denied: NativeDecision = kernel.approvalCheck('not_a_tool', {});
    assert.equal(denied.decision, 'deny');
  });

  test.skipIf(!nativeReady)('会话提交/出站 Op/上下文渲染/token 估算', () => {
    const ops = kernel.sessionSubmit({ kind: 'userInput', text: 'hello' });
    assert.ok(Array.isArray(ops));
    assert.ok(ops.length >= 1);
    const drained = kernel.sessionOps();
    assert.ok(Array.isArray(drained));
    const rendered = kernel.contextRender();
    assert.ok(rendered.tokens > 0);
    assert.ok(rendered.context.includes('user: hello'));
    assert.ok(kernel.estimateTokens([{ content: 'hello world' }]) > 0);
  });

  test.skipIf(!nativeReady)('工具执行：成功 / 业务拒绝（rejected）/ 不存在（非拒绝失败）', () => {
    const read = kernel.toolCall('fs.read_file', { path: 'a.txt' }, 'c-read');
    assert.equal(read.ok, true);
    assert.ok(read.output.includes('hello'));
    assert.equal(read.wrapped, false);
    assert.equal(read.rejected, false);
    assert.equal(read.error, undefined);
    assert.ok(Array.isArray(read.ops));

    const write = kernel.toolCall('fs.write_file', { path: 'w.txt', content: 'abc' }, 'c-write');
    assert.equal(write.ok, true);

    const rejected = kernel.toolCall('fs.write_file', { path: '../escape.txt', content: 'x' }, 'c-escape');
    assert.equal(rejected.ok, false);
    assert.equal(rejected.rejected, true);
    assert.ok((rejected.error ?? '').length > 0);

    const missing = kernel.toolCall('fs.list_dir', { path: 'no-such-dir' }, 'c-missing');
    assert.equal(missing.ok, false);
    assert.equal(missing.rejected, true);

    const unknown = kernel.toolCall('nope.tool', { a: 1 }, 'c-unknown');
    assert.equal(unknown.ok, false);
    assert.equal(unknown.rejected, false);
    assert.ok((unknown.error ?? '').includes('工具不存在'));
  });

  test.skipIf(!nativeReady)('未知方法走 call 的 ok=false 抛错路径', () => {
    assert.throws(() => kernel.call('no.such.method'), /unknown method/u);
    assert.throws(() => kernel.sessionSubmit({ kind: 'no.such.kind' }), /unknown submission kind/u);
  });

  test.skipIf(!nativeReady)('fs 扫描/搜索/遍历：形状、边界与选项覆盖', () => {
    const tree = kernel.scanTree(workspace, '.', 2);
    assert.equal(tree.ok, true);
    assert.equal(tree.root.length > 0, true);
    assert.ok(tree.tree.length >= 1);

    const escaped = kernel.scanTree(workspace, '../..', 1);
    assert.equal(escaped.ok, false);
    assert.equal(escaped.root, '');
    assert.deepEqual(escaped.tree, []);

    assert.deepEqual(kernel.searchPaths(workspace, '').files, []);
    const searched = kernel.searchPaths(workspace, 'b.ts', { limit: 1, maxDepth: 1, maxVisited: 10 });
    assert.equal(searched.ok, true);
    assert.equal(searched.files[0]?.label, 'b.ts');
    assert.equal(typeof kernel.searchPaths(workspace, 'a.txt').files[0]?.kind, 'string');

    const walked = kernel.walkFiles(workspace, {
      maxFiles: 1,
      maxDepth: 1,
      includeHidden: false,
      ignoredDirs: ['sub'],
    });
    assert.equal(walked.ok, true);
    assert.equal(walked.truncated, true);
    // 截断子集由 readdir 顺序决定（LIFO DFS 不预排序）：ext4 的 readdir 是哈希序，
    // a.txt / w.txt 谁先枚举到谁进入截断窗口——钉「集合 ⊆ 全量文件、恰 1 个」而非具体名字。
    const plainFiles = kernel.walkFiles(workspace).files;
    assert.equal(walked.files.length, 1);
    assert.ok(plainFiles.includes(walked.files[0] ?? ''), '截断条目必须是全量文件之一');
    const walkedPlain = kernel.walkFiles(workspace);
    assert.equal(walkedPlain.ok, true);
    assert.ok(walkedPlain.files.length >= 1);
  });

  test.skipIf(!nativeReady)('三方合并：成功取 content，冲突取 reason/conflicts', () => {
    const merged = kernel.mergeThreeWay('a\nb\nc', 'A\nb\nc', 'a\nb\nC');
    assert.equal(merged.ok, true);
    assert.equal(merged.content, 'A\nb\nC');
    assert.deepEqual(merged.conflicts, []);

    const conflicted = kernel.mergeThreeWay('a\nb\nc', 'X\nb\nc', 'Y\nb\nc');
    assert.equal(conflicted.ok, false);
    assert.equal(conflicted.reason, 'conflict');
    assert.equal(conflicted.conflicts.length, 1);
    assert.equal(conflicted.content, undefined);
  });

  test.skipIf(nativeReady)('原生不可用时的诚实降级（本机不适用）', () => {
    assert.equal(kernel.available(), false);
    assert.throws(() => kernel.ping(), (error: unknown) => error instanceof NativeKernelUnavailableError);
  });
});
