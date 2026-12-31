import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
import { IntegrationTree } from '../../src/kernel/autonomy/workflowIsolation/integrationTree.ts';
import { WorkflowIsolation } from '../../src/kernel/autonomy/workflowIsolation.ts';
import { BoundedFileObserver } from '../../src/kernel/util/api/fileAccess.ts';

const repository = () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'isolated-integration-')));
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }));
  const repo = join(parent, 'repo');
  const root = join(parent, 'separate', 'candidate');
  mkdirSync(repo);
  mkdirSync(dirname(root));
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', timeout: 15_000 });
  git('init', '--quiet');
  git('config', 'core.hooksPath', join(parent, 'no-hooks'));
  writeFileSync(join(repo, 'file'), 'base');
  git('add', 'file');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    'commit', '--quiet', '--no-gpg-sign', '-m', 'fixture');
  return { root, repo };
};

test('必须从 Git 根创建隔离，未准备补丁不可提交，空补丁和删除文件分别验证', async () => {
  const { root, repo } = repository();
  const nested = join(repo, 'nested');
  mkdirSync(nested);
  const files = new BoundedFileObserver();
  const invalid = new WorkflowIsolation(root, nested, files);
  assert.throws(() => invalid.initializeGit(), /必须是仓库根目录/);
  const isolated = new WorkflowIsolation(root, repo, files);
  isolated.initializeGit();
  await assert.rejects(isolated.commit(), /未准备/);
  assert.deepEqual(isolated.changedPaths(), []);
  assert.deepEqual(await isolated.commit(), { ok: true, state: 'unchanged' });
  rmSync(join(root, 'file'));
  assert.deepEqual(isolated.changedPaths(), ['file']);
  const merged = await isolated.commit();
  assert.equal(merged.state, 'identical');
  assert.equal(merged.deliverable, false);
  assert.equal(existsSync(join(repo, 'file')), false);
  isolated.discard();
  assert.equal(existsSync(root), false);
  mkdirSync(root);
  writeFileSync(join(root, 'detached'), 'temporary');
  isolated.discard();
  assert.equal(existsSync(root), false);
});

test('扫描后面的文件时改动已哈希的文件，路径集合不变也应拒绝集成', async () => {
  const { repo } = repository();
  writeFileSync(join(repo, 'a'), 'first');
  writeFileSync(join(repo, 'b'), 'second');
  const reader = new BoundedFileObserver();
  const digest = reader.digest.bind(reader);
  vi.spyOn(reader, 'digest').mockImplementation(async (file, stat, signal) => {
    if (file === join(repo, 'b')) writeFileSync(join(repo, 'a'), 'changed');
    return digest(file, stat, signal);
  });
  await assert.rejects(new IntegrationTree(reader).revision(repo), { code: 'CONFLICT' });
});

test('布尔回调可以确认应用操作，不能替代父级验收或再次应用', async () => {
  const { root, repo } = repository();
  const isolated = new WorkflowIsolation(root, repo, new BoundedFileObserver());
  isolated.initializeGit();
  writeFileSync(join(root, 'file'), 'change');
  assert.deepEqual(isolated.changedPaths(), ['file']);
  const report = await isolated.commit(async () => true);
  assert.equal(report.applied, true);
  assert.equal(report.deliverable, false);
  await assert.rejects(isolated.commit(), { code: 'CONFLICT' });
  isolated.discard();
}, 45_000);

test('候选文件太大、内容不可核验或核验中出现额外变更，保留补丁且不改动父树', async () => {
  const { root, repo } = repository();
  const reader = new BoundedFileObserver();
  const path = join(root, 'file');
  let mode: 'too-large' | 'unreadable' | 'concurrent' = 'too-large';
  const isolated = new WorkflowIsolation(root, repo, {
    identity: reader.identity.bind(reader), read: reader.read.bind(reader),
    digest: async (file, info) => {
      if (mode === 'unreadable') return undefined;
      const digest = await reader.digest(file, info);
      if (mode === 'concurrent') writeFileSync(join(root, 'other'), 'new input');
      return digest;
    },
  });
  isolated.initializeGit();
  writeFileSync(path, 'candidate');
  assert.deepEqual(isolated.changedPaths(), ['file']);
  truncateSync(path, 64 * 1024 * 1024 + 1);
  for (mode of ['too-large', 'unreadable', 'concurrent'] as const) {
    if (mode !== 'too-large') writeFileSync(path, 'candidate');
    const result = await isolated.commit();
    assert.equal(result.state, 'apply-failed');
    assert.equal(result.ok, false);
    assert.ok(result.patchPath);
    assert.match(readFileSync(result.patchPath, 'utf8'), /candidate/);
    assert.equal(readFileSync(join(repo, 'file'), 'utf8'), 'base');
  }
  isolated.discard();
});

test('应用后核验抛错且补丁无法写入时，即使执行清理也要保留候选工作树', async () => {
  const { root, repo } = repository();
  const isolated = new WorkflowIsolation(root, repo, new BoundedFileObserver());
  isolated.initializeGit();
  writeFileSync(join(root, 'file'), 'candidate');
  assert.deepEqual(isolated.changedPaths(), ['file']);
  const container = dirname(root);
  const moved = container + '-moved';
  await assert.rejects(isolated.commit(async () => {
    // 切断补丁目录而保留原目录内容，不依赖操作系统权限位。
    renameSync(container, moved);
    writeFileSync(container, 'occupied');
    throw new Error('integration check interrupted');
  }), /已保留隔离工作树/);
  rmSync(container);
  renameSync(moved, container);
  isolated.discard();
  assert.equal(readFileSync(join(root, 'file'), 'utf8'), 'candidate');
});

test('Git 快照跳过硬链接，恢复目标不能跨过最初索引身份和条目总数', async () => {
  const { repo } = repository();
  const snapshots = new GitWorkspaceSnapshot();
  const baseline = await snapshots.capture(repo);
  const loose = join(repo, 'loose');
  writeFileSync(loose, 'external');
  linkSync(loose, join(repo, 'alias'));
  const current = await snapshots.capture(repo);
  assert.deepEqual(current.entries.map(item => item.relPath).sort(), ['alias', 'loose']);
  assert.ok(current.entries.every(item => item.skipped && item.skipReason === 'file-changed-or-linked'));
  const entries = Array.from({ length: 4096 }, (_, index) => ({ relPath: 'saved-' + index, content: null }));
  await assert.rejects(snapshots.restoreTargets(repo, { ...current, entries }), /恢复范围过大/);
  await assert.rejects(snapshots.restoreTargets(repo, { ...baseline, workspaceIdentity: 'different' }), /暂存区已经改变/);
  assert.equal(readFileSync(loose, 'utf8'), 'external');
});
