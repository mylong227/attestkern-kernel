import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { WorkspaceRevision } from '../../src/kernel/adapters/workspace/workspaceRevision.ts';
import { GitWorkspaceSnapshot } from '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
import { WorkspaceGuard } from '../../src/kernel/util/workspaceGuard.ts';
import { WorkspaceFileWalker } from '../../src/kernel/util/api/workspaceFiles.ts';

const workspace = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'revision-boundary-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test('工作区版本不接受重复后像，无法安全枚举时返回明确原因', async () => {
  const root = workspace();
  const source = new WorkspaceRevision();
  const aliases = new Map([['x', 'a'], ['./x', 'b']]);
  assert.equal((await source.inspect(root, undefined, aliases)).reason, 'duplicate-postimage');
  const dependencies = join(root, 'node_modules');
  mkdirSync(join(dependencies, '.modules.yaml'), { recursive: true });
  assert.equal((await source.inspect(root)).reason, 'unsafe-dependency-marker');
  rmSync(dependencies, { recursive: true });
  const deep = join(root, ...Array<string>(WorkspaceFileWalker.DEFAULT_MAX_DEPTH + 1).fill('d'));
  mkdirSync(deep, { recursive: true });
  const result = await source.inspect(root);
  assert.equal(result.reason, 'depth-limit');
  assert.equal(result.revision, undefined);
});

test('Windows 后像路径大小写等价，冲突摘要和重复路径仍然拒绝', async () => {
  const root = workspace();
  writeFileSync(join(root, 'Case.ts'), 'saved');
  const source = new WorkspaceRevision();
  const digest = createHash('sha256').update('saved').digest('hex');
  const inspect = (pairs: [string, string][]) => source.inspect(root, undefined, new Map(pairs));
  if (process.platform === 'win32') {
    assert.ok((await inspect([['case.ts', digest]])).revision);
    assert.equal((await inspect([['case.ts', 'other']])).reason, 'postimage-changed');
    assert.equal((await inspect([['case.ts', digest], ['Case.ts', digest]])).reason, 'duplicate-postimage');
  } else {
    assert.equal((await inspect([['case.ts', digest]])).reason, 'unobserved-postimage');
  }
});

test('Git 清单越界、无法解码、混入目录或依赖根为普通文件，拒绝签发版本', async () => {
  const root = workspace();
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'dir'));
  const check = async (manifest: string, reason: string) => {
    const source = new WorkspaceRevision(undefined, { manifest: async () => manifest });
    assert.deepEqual(await source.inspect(root), { scope: 'unavailable', reason, revision: undefined });
  };
  await check('a\0'.repeat(WorkspaceFileWalker.DEFAULT_MAX_FILES + 1), 'file-limit');
  await check('broken\ufffdname\0', 'invalid-manifest');
  await check('dir\0', 'unsafe-entry');
  writeFileSync(join(root, 'node_modules'), 'not a directory');
  await check('', 'unsafe-directory');
});

test('Git 首尾清单不一致或工作区入口指向另一棵树时不保留旧版本', async () => {
  const parent = workspace();
  const root = join(parent, 'first');
  const second = join(parent, 'second');
  const alias = join(parent, 'active');
  mkdirSync(join(root, '.git'), { recursive: true });
  mkdirSync(second);
  symlinkSync(root, alias, 'junction');
  writeFileSync(join(root, 'a'), 'content');
  let calls = 0;
  const changed = new WorkspaceRevision(undefined, { manifest: async () => ++calls === 1 ? 'a\0' : '' });
  assert.equal((await changed.inspect(alias)).reason, 'manifest-changed');
  let reads = 0;
  const redirected = new WorkspaceRevision(undefined, { manifest: async () => {
    if (++reads === 2) {
      rmSync(alias);
      symlinkSync(second, alias, 'junction');
    }
    return 'a\0';
  } });
  assert.equal((await redirected.inspect(alias)).reason, 'root-changed');
  assert.equal(realpathSync(alias), second);
});

test('路径核对只对暂不存在的子文件回查父级，拒绝权限错误和无法确认的祖先', () => {
  const root = workspace();
  const denied = new WorkspaceGuard(root, path => {
    if (path === root) return root;
    throw Object.assign(new Error('permission'), { code: 'EACCES' });
  });
  assert.equal(denied.isInside('child'), false);
  let calls = 0;
  const disappeared = new WorkspaceGuard(root, path => {
    if (++calls === 1) return path;
    throw Object.assign(new Error('gone'), { code: 'ENOENT' });
  });
  assert.throws(() => disappeared.resolveSafe('nested/file'), /无法确认路径/);
  const parentFile = new WorkspaceGuard(root, path => {
    if (path === root) return root;
    throw Object.assign(new Error('missing parent'), { code: 'ENOTDIR' });
  });
  assert.equal(parentFile.resolveSafe('pending'), resolve(root, 'pending'));
  if (process.platform === 'win32') {
    const guard = new WorkspaceGuard(root);
    assert.equal(guard.isInside(root.toUpperCase()), true);
  }
});

test('恢复预览拒绝外部根、重复路径及过大的目标，缺失文件区分无需操作与重建', async () => {
  const root = workspace();
  const snapshot = new GitWorkspaceSnapshot({ maxFileBytes: 4 });
  writeFileSync(join(root, 'a'), 'a');
  const entries = [
    { relPath: 'a', content: 'longer' },
    { relPath: 'A', content: 'a' },
    { relPath: 'new', content: 'new' },
    { relPath: 'removed', content: null },
  ];
  const result = await snapshot.preview(root, { root, entries });
  assert.deepEqual(result.map(item => item.action), ['skipped', 'conflict', 'would-write', 'keep']);
  const outside = await snapshot.preview(root, { root: join(root, 'other'), entries });
  assert.ok(outside.every(item => item.action === 'conflict'));
  await assert.rejects(snapshot.restoreTargets(root, { root, entries }), /缺少原始工作区证明/);
});
