/**
 * 覆盖补测：`adapters/workspace/gitWorkspaceSnapshot.ts`（按 HEAD 差异的捕获/还原）。
 *
 * `execFile` 换成脚本化桩（**不跑 git**），文件系统用真实临时目录（前缀 `attestkern-cov-k-`）：
 * 覆盖 porcelain 各状态（修改 / 删除 / 新增 / 重命名 / 复制）、HEAD 回退与缺失、
 * 非普通文件 / 单文件上限 / 总量预算 / 二进制 base64、restore 的写入 / 删除 / 跳过 /
 * 越界遏制，以及选项归一化与 git 失败 fail-closed。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, test, vi } from 'vitest';

import type { FileSnapshot } from '../../../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';

const cp = vi.hoisted(() => ({ execFile: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (...args: unknown[]): unknown => cp.execFile(...args),
  };
});

const { GitWorkspaceSnapshot } = await import(
  '../../../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts'
);

interface GitFixture {
  readonly porcelain: string;
  readonly head?: Readonly<Record<string, string | undefined>>;
  readonly revParseFails?: boolean;
}

const installGit = (fixture: GitFixture): void => {
  cp.execFile.mockImplementation((...args: unknown[]) => {
    const raw = args[1] as string[];
    // 生产实现会在最前面加 -c core.fsmonitor=false -c core.hooksPath=… 硬化对；
    // 桩按去掉硬化前缀后的子命令分发，硬化本身由独立判据断言。
    let start = 0;
    while (raw[start] === '-c') start += 2;
    const argv = raw.slice(start);
    const options = args[2] as { readonly encoding?: string };
    const callback = args[3] as (error: Error | null, stdout: string | Buffer) => void;
    const sub = argv[0];
    if (sub === 'rev-parse') {
      if (fixture.revParseFails === true) callback(new Error('not a git repository'), '');
      else callback(null, 'true');
      return;
    }
    if (sub === 'status') {
      callback(null, fixture.porcelain);
      return;
    }
    if (sub === 'show') {
      const key = argv[1] ?? '';
      const content = fixture.head?.[key];
      if (content === undefined) {
        callback(new Error(`missing ${key}`), '');
        return;
      }
      callback(null, options.encoding === 'buffer' ? Buffer.from(content, 'utf8') : content);
      return;
    }
    callback(new Error(`unexpected git args: ${argv.join(' ')}`), '');
  });
};

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-k-git-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});
afterEach(() => {
  cp.execFile.mockReset();
});

test('capture：工作树干净（porcelain 为空）⇒ 零条目', async () => {
  installGit({ porcelain: '' });
  const snapshot = await new GitWorkspaceSnapshot().capture(await tempRoot());
  assert.deepEqual(snapshot.entries, []);
  assert.equal(cp.execFile.mock.calls.length, 2, 'rev-parse + status');
});

test('capture：修改/新增取磁盘内容；删除回退 HEAD；NUL 分隔', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'modified.txt'), 'modified-now', 'utf8');
  await writeFile(join(root, 'new.txt'), 'brand-new', 'utf8');
  installGit({
    porcelain: ' M modified.txt\0?? new.txt\0 D deleted.txt\0',
    head: {
      'HEAD:modified.txt': 'ignored',
      'HEAD:new.txt': 'ignored',
      'HEAD:deleted.txt': 'head-version',
    },
  });
  const snapshot = await new GitWorkspaceSnapshot().capture(root);
  assert.deepEqual(snapshot.entries, [
    { relPath: 'modified.txt', content: 'modified-now' },
    { relPath: 'new.txt', content: 'brand-new' },
    { relPath: 'deleted.txt', content: 'head-version' },
  ]);
  assert.equal(snapshot.root, resolve(root));
});

test('capture：重命名/复制（R/C）⇒ 新路径取内容、旧路径标记删除；空片段跳过', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'renamed.txt'), 'renamed-content', 'utf8');
  installGit({
    porcelain: ' R renamed.txt\0old-name.txt\0 R \0ghost-old.txt\0R  only-new.txt\0\0',
    head: { 'HEAD:renamed.txt': 'ignored', 'HEAD:only-new.txt': 'from-head' },
  });
  const snapshot = await new GitWorkspaceSnapshot().capture(root);
  assert.deepEqual(snapshot.entries, [
    { relPath: 'renamed.txt', content: 'renamed-content' },
    { relPath: 'old-name.txt', content: null },
    { relPath: 'ghost-old.txt', content: null },
    { relPath: 'only-new.txt', content: 'from-head' },
  ]);
});

test('capture：重命名行位于末尾（无后续片段）⇒ 旧路径按空串处理；空路径行跳过', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'tail.txt'), 'tail', 'utf8');
  installGit({ porcelain: ' R tail.txt' });
  const tail = await new GitWorkspaceSnapshot().capture(root);
  assert.deepEqual(tail.entries, [{ relPath: 'tail.txt', content: 'tail' }]);

  installGit({ porcelain: ' M ' });
  const empty = await new GitWorkspaceSnapshot().capture(root);
  assert.deepEqual(empty.entries, []);
});

test('capture：非普通文件 / 超过单文件上限 ⇒ skipped（不进入 JSON）', async () => {
  const root = await tempRoot();
  await mkdir(join(root, 'dir.txt'));
  await writeFile(join(root, 'big.txt'), 'toolarge', 'utf8');
  installGit({ porcelain: ' M dir.txt\0 M big.txt\0' });
  const snapshot = await new GitWorkspaceSnapshot({ maxFileBytes: 3 }).capture(root);
  assert.deepEqual(snapshot.entries, [
    { relPath: 'dir.txt', content: null, skipped: true, skipReason: 'not-a-regular-file' },
    {
      relPath: 'big.txt',
      content: null,
      skipped: true,
      skipReason: 'too-large: 8 bytes > 3',
    },
  ]);
});

test('capture：HEAD 回退字节也受单文件上限约束；show 失败 ⇒ content null', async () => {
  const root = await tempRoot();
  installGit({
    porcelain: ' D big-deleted.txt\0 D missing.txt\0',
    head: { 'HEAD:big-deleted.txt': 'head-content' },
  });
  const snapshot = await new GitWorkspaceSnapshot({ maxFileBytes: 3 }).capture(root);
  assert.deepEqual(snapshot.entries, [
    {
      relPath: 'big-deleted.txt',
      content: null,
      skipped: true,
      skipReason: 'too-large: 12 bytes > 3',
    },
    { relPath: 'missing.txt', content: null },
  ]);
});

test('capture：总字节预算 ⇒ 后续条目 skipped（snapshot-budget）', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'a.txt'), 'aaaa', 'utf8');
  await writeFile(join(root, 'b.txt'), 'bbbb', 'utf8');
  installGit({ porcelain: ' M a.txt\0 M b.txt\0' });
  const snapshot = await new GitWorkspaceSnapshot({ maxTotalBytes: 5 }).capture(root);
  assert.deepEqual(snapshot.entries, [
    { relPath: 'a.txt', content: 'aaaa' },
    {
      relPath: 'b.txt',
      content: null,
      skipped: true,
      skipReason: 'snapshot-budget: 8 bytes > 5',
    },
  ]);
});

test('capture：非 UTF-8 往返字节 ⇒ base64 编码（不静默替换成 U+FFFD）', async () => {
  const root = await tempRoot();
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
  await writeFile(join(root, 'raw.bin'), bytes);
  installGit({ porcelain: ' M raw.bin\0' });
  const snapshot = await new GitWorkspaceSnapshot().capture(root);
  assert.deepEqual(snapshot.entries, [
    { relPath: 'raw.bin', content: bytes.toString('base64'), encoding: 'base64' },
  ]);
});

test('capture：git 失败（非仓库）⇒ fail-closed 上抛', async () => {
  installGit({ porcelain: '', revParseFails: true });
  await assert.rejects(new GitWorkspaceSnapshot().capture(await tempRoot()), /not a git repository/);
});

test('restore：仅本实例捕获的快照原件允许直接还原，预览后必须保持前像一致', async () => {
  const root = await tempRoot();
  const file = join(root, 'a.txt');
  await writeFile(file, 'before');
  installGit({ porcelain: ' M a.txt\0' });
  const adapter = new GitWorkspaceSnapshot();
  const image = await adapter.capture(root);
  await writeFile(file, 'modified');
  await assert.rejects(adapter.restore(root, structuredClone(image)), { code: 'CONFLICT' });
  await adapter.restore(root, image);
  assert.equal(await readFile(file, 'utf8'), 'before');
  const unchanged = await adapter.capture(root);
  await adapter.restore(root, unchanged);
  const second = await adapter.capture(root);
  await adapter.preview(root, second);
  await writeFile(file, 'edited');
  await assert.rejects(adapter.restore(root, unchanged), { code: 'CONFLICT' });
  await assert.rejects(adapter.restore(root, second), { code: 'CONFLICT' });
  await assert.rejects(adapter.restore(root, second), { code: 'CONFLICT' });
  assert.equal(await readFile(file, 'utf8'), 'edited');
});

test('restore：文本/base64 写回、content=null 删除、skipped 跳过', async () => {
  const root = await tempRoot();
  await mkdir(join(root, 'nested'), { recursive: true });
  await writeFile(join(root, 'nested', 'text.txt'), 'old', 'utf8');
  await writeFile(join(root, 'gone.txt'), 'will-be-removed', 'utf8');
  await writeFile(join(root, 'keep.txt'), 'untouched', 'utf8');
  const snapshot: FileSnapshot = {
    root,
    entries: [
      { relPath: 'nested/text.txt', content: 'restored' },
      { relPath: 'gone.txt', content: null },
      { relPath: 'keep.txt', content: null, skipped: true, skipReason: 'too-large' },
      { relPath: 'nested/deep/binary.bin', content: Buffer.from('bin').toString('base64'), encoding: 'base64' },
    ],
  };
  // 根带尾分隔符：restore 内部会归一化。
  const adapter = new GitWorkspaceSnapshot();
  await adapter.preview(root, snapshot);
  await adapter.restore(`${root}/`, snapshot);
  assert.equal(await readFile(join(root, 'nested', 'text.txt'), 'utf8'), 'restored');
  assert.equal(existsSync(join(root, 'gone.txt')), false);
  assert.equal(await readFile(join(root, 'keep.txt'), 'utf8'), 'untouched');
  assert.equal(await readFile(join(root, 'nested', 'deep', 'binary.bin'), 'utf8'), 'bin');
});

test('restore：越界 relPath 被遏制（不写工作区外）', async () => {
  const root = await tempRoot();
  const outside = resolve(root, '..', 'attestkern-cov-k-escape.txt');
  await rm(outside, { force: true });
  const snapshot: FileSnapshot = {
    root,
    entries: [{ relPath: '../attestkern-cov-k-escape.txt', content: 'escaped' }],
  };
  await new GitWorkspaceSnapshot().restore(root, snapshot);
  assert.equal(existsSync(outside), false, '快照可被篡改，restore 前必须遏制在 root 内');
});

test('选项归一化：非法/非正/小数回落默认值（构造不抛错）', async () => {
  const root = await tempRoot();
  await writeFile(join(root, 'a.txt'), 'aaaa', 'utf8');
  installGit({ porcelain: ' M a.txt\0' });
  const snapshot = await new GitWorkspaceSnapshot({
    maxFileBytes: Number.NaN,
    maxTotalBytes: -1,
  }).capture(root);
  assert.deepEqual(snapshot.entries, [{ relPath: 'a.txt', content: 'aaaa' }]);

  // 小数向下取整（3.9 → 3）：4 字节文件超限 ⇒ skipped。0 同样回落默认。
  const floored = await new GitWorkspaceSnapshot({ maxFileBytes: 3.9 }).capture(root);
  assert.equal(floored.entries[0]?.skipped, true);
  const zero = await new GitWorkspaceSnapshot({ maxFileBytes: 0 }).capture(root);
  assert.equal(zero.entries[0]?.skipped, undefined);
});

test('常量：默认单文件 2 MiB / 总预算 32 MiB（对外契约）', () => {
  assert.equal(GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES, 2 * 1024 * 1024);
  assert.equal(GitWorkspaceSnapshot.DEFAULT_MAX_TOTAL_BYTES, 32 * 1024 * 1024);
  assert.equal(new GitWorkspaceSnapshot().name, 'git');
});
