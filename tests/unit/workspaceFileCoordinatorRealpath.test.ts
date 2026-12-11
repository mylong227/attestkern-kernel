/**
 * 工作区写入的 TOCTOU 收口（2026-12-05 CR P2）：父目录被换成 junction/symlink 指向工作区外时，
 * 写入前必须拒绝——字符串包含检查在链接替换后不再代表真实落点。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';

const roots: string[] = [];

const rootOf = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    WorkspaceFileCoordinator.forget(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('父目录被替换为指向工作区外的链接 ⇒ 写入前拒绝', async () => {
  const root = rootOf('attestkern-toctou-root-');
  const outside = rootOf('attestkern-toctou-outside-');
  const link = join(root, 'swap');
  try {
    symlinkSync(outside, link, 'junction');
  } catch {
    // 无创建 junction 权限的平台：该攻击面不可复现，跳过（不伪造通过）。
    return;
  }
  const coordinator = WorkspaceFileCoordinator.of(root);
  await assert.rejects(
    coordinator.withWrite(join(link, 'escape.txt'), async () => 'should-not-run'),
    /工作区外/u,
  );
});

test('正常父目录下写入照常执行', async () => {
  const root = rootOf('attestkern-toctou-ok-');
  const coordinator = WorkspaceFileCoordinator.of(root);
  const task = await coordinator.withWrite(join(root, 'ok.txt'), async () => 'ran');
  assert.equal(task, 'ran');
});
