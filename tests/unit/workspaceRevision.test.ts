import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { WorkspaceRevision } from '../../src/kernel/adapters/workspace/workspaceRevision.ts';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
import { BoundedFileObserver } from '../../src/kernel/util/api/fileAccess.ts';

test('预览与版本采样共用有界读取，先查后换、文件增长、重复硬链均不产生可信内容', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bounded-read-'));
  const files = new BoundedFileObserver();
  const file = join(root, 'a');
  try {
    await writeFile(file, 'a');
    const before = await lstat(file, { bigint: true });
    assert.equal(await files.read(file, before, 0), undefined);
    await rename(file, join(root, 'former'));
    await writeFile(file, 'b');
    assert.equal(await files.read(file, before, 1), undefined);
    const next = await lstat(file, { bigint: true });
    await truncate(file, 65536);
    assert.equal(await files.read(file, next, 1), undefined);
    await link(join(root, 'former'), join(root, 'linked'));
    await writeFile(join(root, 'ok'), 'same');
    await writeFile(join(root, 'extra'), '!');
    const preview = await new GitWorkspaceSnapshot({ maxFileBytes: 4, maxTotalBytes: 4 }).preview(root, {
      root, entries: [
        { relPath: 'a', content: 'b' }, { relPath: 'linked', content: 'a' },
        { relPath: 'ok', content: 'same' }, { relPath: 'extra', content: '!' },
      ],
    });
    assert.deepEqual(preview.map(row => row.action), ['skipped', 'conflict', 'keep', 'skipped']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('工作区版本覆盖未跟踪、同长度修改、改名和删除，排除内核运行材料', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revision-'));
  const reader = new WorkspaceRevision();
  try {
    const initial = await reader.observe(root);
    assert.match(initial ?? '', /^[a-f0-9]{64}$/u);
    const source = join(root, 'a.ts');
    await writeFile(source, 'a');
    const first = await reader.observe(root);
    assert.ok(first && first !== initial);
    await mkdir(join(root, '.attestkern'));
    await writeFile(join(root, '.attestkern', 'event'), 'unrelated');
    assert.equal(await reader.observe(root), first);
    await writeFile(source, 'b');
    const second = await reader.observe(root);
    assert.ok(second && second !== first);
    await rename(source, join(root, 'b.ts'));
    assert.notEqual(await reader.observe(root), second);
    await rm(join(root, 'b.ts'));
    assert.equal(await reader.observe(root), initial);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(await reader.observe(root), undefined);
});

test('Git 工作区按文件清单采样，忽略构建产物仍须解释所有后像和依赖变化', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revision-manifest-'));
  let names = 'a.ts\0deleted.ts\0';
  const reader = new WorkspaceRevision(undefined, { manifest: async () => names });
  try {
    await mkdir(join(root, '.git'));
    await mkdir(join(root, 'node_modules'));
    const dependency = join(root, 'node_modules', 'probe.cjs');
    await writeFile(dependency, 'a');
    await writeFile(join(root, 'a.ts'), 'source');
    const first = await reader.observe(root);
    assert.ok(first);
    await writeFile(join(root, 'ignored.tmp'), 'ignored');
    assert.equal(await reader.observe(root), first);
    assert.equal(await reader.observe(root, undefined, new Map([['ignored.tmp', first]])), undefined);
    await writeFile(dependency, 'b');
    assert.notEqual(await reader.observe(root), first);
    await writeFile(join(root, 'node_modules', '.package-lock.json'), '{}');
    const installed = await reader.observe(root);
    assert.ok(installed);
    await writeFile(join(root, 'node_modules', '.package-lock.json'), '{"version":2}');
    assert.notEqual(await reader.observe(root), installed);
    const clean = await reader.observe(root);
    names += 'ignored.tmp\0';
    assert.notEqual(await reader.observe(root), clean);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('已有文件必须纳入总量，恰好到上限仍允许，额外一字节显示原因', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revision-budget-'));
  const reader = new WorkspaceRevision();
  try {
    await writeFile(join(root, 'existing'), Buffer.alloc(131));
    const target = join(root, 'target');
    await writeFile(target, 'x');
    const rest = GitWorkspaceSnapshot.DEFAULT_MAX_TOTAL_BYTES - 131;
    await truncate(target, rest - 1);
    const below = await reader.inspect(root);
    assert.equal(below.scope, 'workspace');
    assert.ok(below.revision);
    await truncate(target, rest);
    const exact = await reader.inspect(root);
    assert.ok(exact.revision);
    assert.notEqual(exact.revision, below.revision);
    await truncate(target, rest + 1);
    assert.deepEqual(await reader.inspect(root), { revision: undefined, reason: 'byte-limit', scope: 'unavailable' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('工作区拒绝超限、链接与已取消的采样，工作树根不串用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revision-'));
  const reader = new WorkspaceRevision();
  try {
    const sub = join(root, 'sub');
    await mkdir(sub);
    assert.notEqual(await reader.observe(root), await reader.observe(sub));
    const file = join(root, 'file');
    await writeFile(file, 'x');
    await link(file, join(root, 'alias'));
    assert.equal(await reader.observe(root), undefined);
    await rm(join(root, 'alias'));
    await truncate(file, GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES + 1);
    const streamed = await reader.observe(root);
    assert.ok(streamed);
    await truncate(file, GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES + 2);
    assert.notEqual(await reader.observe(root), streamed);
    await truncate(file, GitWorkspaceSnapshot.DEFAULT_MAX_TOTAL_BYTES + 1);
    assert.equal(await reader.observe(root), undefined);
    await rm(file);
    await symlink(sub, join(root, 'linked'), 'junction');
    assert.equal(await reader.observe(root), undefined);
    await assert.rejects(reader.observe(root, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(await reader.observe(''), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
