/**
 * 工作区快照的链接遏制（2026-12-12 CR5 P2 / R5-p24-6）。
 *
 * 判据：
 *  - 采集：经 junction/symlink 指向区外的路径不得把区外内容读进快照；链接本身明确拒绝并标记
 *    `skipped`（不静默跟随）；
 *  - 回滚：越界路径经 realpath 遏制；目标本身是链接时拒绝跟写/跟删（保留现场），
 *    区外文件不得被创建或修改。
 */
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, test, vi } from 'vitest';

import type { FileSnapshot } from '../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';

const cp = vi.hoisted(() => ({ execFile: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: (...args: unknown[]): unknown => cp.execFile(...args),
  };
});

const { GitWorkspaceSnapshot } = await import(
  '../../src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts'
);

/** 安装只认识 rev-parse/status/show 的 git 桩（不跑真实 git）。 */
const installGit = (porcelain: string, head: Readonly<Record<string, string>> = {}): void => {
  cp.execFile.mockImplementation((...args: unknown[]) => {
    const raw = args[1] as string[];
    let start = 0;
    while (raw[start] === '-c') start += 2;
    const argv = raw.slice(start);
    const callback = args[3] as (error: Error | null, stdout: string | Buffer) => void;
    const sub = argv[0];
    if (sub === 'rev-parse') {
      callback(null, 'true');
      return;
    }
    if (sub === 'status') {
      callback(null, porcelain);
      return;
    }
    if (sub === 'show') {
      const content = head[argv[1] ?? ''];
      if (content === undefined) {
        callback(new Error(`missing ${String(argv[1])}`), '');
        return;
      }
      callback(null, content);
      return;
    }
    callback(new Error(`unexpected git args: ${argv.join(' ')}`), '');
  });
};

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-git-symlink-'));
  roots.push(root);
  return root;
};

/** 目录链接：Windows 用 junction（无需管理员），POSIX 用 dir symlink。 */
const linkDir = (target: string, link: string): Promise<void> =>
  symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');

const removeLink = async (link: string): Promise<void> => {
  await rm(link, { recursive: true, force: true });
};

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

afterEach(() => {
  cp.execFile.mockReset();
});

test('capture：经 junction 指向区外的文件不得把区外内容读进快照', async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await writeFile(join(outside, 'secret.txt'), 'OUTSIDE-SECRET', 'utf8');
  const link = join(root, 'leak');
  await linkDir(outside, link);
  try {
    installGit(' M leak/secret.txt\0');
    const snapshot = await new GitWorkspaceSnapshot().capture(root);
    assert.deepEqual(snapshot.entries, [
      { relPath: 'leak/secret.txt', content: null, skipped: true, skipReason: 'outside-workspace-or-symlink' },
    ]);
    assert.equal(JSON.stringify(snapshot).includes('OUTSIDE-SECRET'), false, '区外内容不得进入快照');
  } finally {
    await removeLink(link);
  }
});

test('capture：条目本身是 junction ⇒ 明确标记 symbolic-link（不跟随、不实体化）', async () => {
  const root = await tempRoot();
  const target = join(root, 'target');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'note.txt'), 'inside', 'utf8');
  const link = join(root, 'linkdir');
  await linkDir(target, link);
  try {
    installGit('?? linkdir\0');
    const snapshot = await new GitWorkspaceSnapshot().capture(root);
    assert.deepEqual(snapshot.entries, [
      { relPath: 'linkdir', content: null, skipped: true, skipReason: 'symbolic-link' },
    ]);
  } finally {
    await removeLink(link);
  }
});

test('restore：经链接指向区外的路径 ⇒ realpath 遏制拒绝（区外文件不被创建/修改）', async () => {
  const root = await tempRoot();
  const outside = await tempRoot();
  await writeFile(join(outside, 'keep.txt'), 'ORIGINAL', 'utf8');
  const link = join(root, 'link');
  await linkDir(outside, link);
  try {
    const snapshot: FileSnapshot = {
      root,
      entries: [{ relPath: 'link/keep.txt', content: 'OVERWRITTEN' }],
    };
    await new GitWorkspaceSnapshot().restore(root, snapshot);
    assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'ORIGINAL', '区外内容不得被回滚改写');
  } finally {
    await removeLink(link);
  }
});

test('restore：目标本身是链接（即使指向区内）⇒ 拒绝跟写/跟删，链接与目标现场保留', async () => {
  const root = await tempRoot();
  const target = join(root, 'target');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'note.txt'), 'KEEP', 'utf8');
  const link = join(root, 'linkdir');
  await linkDir(target, link);
  try {
    const snapshot: FileSnapshot = {
      root,
      entries: [
        { relPath: 'linkdir', content: null },
        { relPath: 'linkdir/note.txt', content: 'OVERWRITTEN' },
      ],
    };
    await new GitWorkspaceSnapshot().restore(root, snapshot);
    assert.equal((await lstat(link)).isSymbolicLink(), true, '链接本身不得被实体化/删除');
    assert.equal(await readFile(join(target, 'note.txt'), 'utf8'), 'KEEP', '不得经链接改写目标文件');
  } finally {
    await removeLink(link);
  }
});
