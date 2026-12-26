/**
 * wave7 / cov-x：SessionArchiveLayout 跨分区搬运的故障面。
 *
 * 通过归档实例注入受控的 `statfsSync` / `copyFileSync`，覆盖
 * 「statfs 不可用 / 空间不足 / 复制内容损坏」三种只在异常环境出现的分支；
 * 临时目录一律 `attestkern-cov-x-` 前缀，用例结束递归清理。
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { archiveFiles, SessionArchiveLayout } from '../../../../src/kernel/adapters/storage/sessionArchiveLayout.ts';

/** 建一个 `attestkern-cov-x-` 临时目录。 */
const tempDirOf = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cov-x-archive-'));

/** 首跳抛 EXDEV、后续走真实 rename 的注入实现。 */
const crossDeviceRename = (src: string) => (from: string, to: string): void => {
  if (from === src) {
    const error = new Error('EXDEV: cross-device link not permitted') as NodeJS.ErrnoException;
    error.code = 'EXDEV';
    throw error;
  }
  renameSync(from, to);
};

test('检查后源文件消失时，归档和恢复都不报告成功', () => {
  const dir = tempDirOf();
  const sessionArchives = new SessionArchiveLayout();
  const move = vi.spyOn(sessionArchives, 'moveFile').mockReturnValue('missing');
  try {
    const main = sessionArchives.mainFileOf(dir, 'active');
    writeFileSync(main, 'active');
    assert.equal(sessionArchives.archive(dir, 'active'), 'missing');
    mkdirSync(SessionArchiveLayout.archiveDirOf(dir), { recursive: true });
    writeFileSync(sessionArchives.archivedFileOf(dir, 'saved'), 'archived');
    assert.equal(sessionArchives.restore(dir, 'saved'), 'missing');
    assert.equal(sessionArchives.ensureMain(dir, 'saved'), 'absent');
  } finally {
    move.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moveFile：跨分区复制内容校验失败时抛可行动错误且保留源文件', () => {
  const dir = tempDirOf();
  try {
    const src = join(dir, 'payload.txt');
    const dest = join(dir, 'out', 'payload.txt');
    writeFileSync(src, 'hello');
    const sessionArchives = new SessionArchiveLayout({
      ...archiveFiles,
      copyFileSync: (source, target, mode) => {
        archiveFiles.copyFileSync(source, target, mode);
        // 保持长度不变，仅内容不同也必须拒绝覆盖。
        writeFileSync(target, 'x'.repeat(readFileSync(source).length));
      },
    });
    assert.throws(
      () => sessionArchives.moveFile(src, dest, crossDeviceRename(src)),
      /跨分区复制校验失败/u,
    );
    assert.equal(existsSync(src), true);
    assert.equal(readFileSync(src, 'utf8'), 'hello');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moveFile：statfs 不可用时跳过空间预检，仍完成跨分区搬运', () => {
  const dir = tempDirOf();
  try {
    const src = join(dir, 'payload.txt');
    const dest = join(dir, 'out', 'payload.txt');
    writeFileSync(src, 'hello');
    const sessionArchives = new SessionArchiveLayout({
      ...archiveFiles, statfsSync: () => { throw new Error('statfs 不可用'); },
    });
    assert.equal(sessionArchives.moveFile(src, dest, crossDeviceRename(src)), 'moved');
    assert.equal(readFileSync(dest, 'utf8'), 'hello');
    assert.equal(existsSync(src), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moveFile：目标分区空间不足时先失败，源文件原样保留', () => {
  const dir = tempDirOf();
  try {
    const src = join(dir, 'payload.txt');
    const dest = join(dir, 'out', 'payload.txt');
    writeFileSync(src, 'hello');
    const sessionArchives = new SessionArchiveLayout({
      ...archiveFiles, statfsSync: () => ({ bavail: 0, bsize: 1 }),
    });
    assert.throws(
      () => sessionArchives.moveFile(src, dest, crossDeviceRename(src)),
      /空间不足/u,
    );
    assert.equal(existsSync(src), true);
    assert.equal(existsSync(dest), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('历史副本无法读取时保留源文件，后续搬运仍可尝试', () => {
  const dir = tempDirOf();
  try {
    const read = vi.fn((): never => { throw new Error('读取中断'); });
    const sessionArchives = new SessionArchiveLayout({ ...archiveFiles, readFileSync: read });
    const main = sessionArchives.mainFileOf(dir, 'active');
    mkdirSync(SessionArchiveLayout.archiveDirOf(dir));
    writeFileSync(main, 'payload');
    writeFileSync(sessionArchives.archivedFileOf(dir, 'active'), 'older');
    const move = vi.spyOn(sessionArchives, 'moveFile').mockReturnValue('missing');
    assert.equal(sessionArchives.archive(dir, 'active'), 'missing');
    assert.equal(read.mock.calls.length, 1);
    assert.equal(move.mock.calls.length, 1);
    assert.equal(readFileSync(main, 'utf8'), 'payload');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sweepTempFiles：名字以 .tmp 结尾的目录清理失败不阻断主流程', () => {
  const dir = tempDirOf();
  try {
    mkdirSync(SessionArchiveLayout.archiveDirOf(dir), { recursive: true });
    const legacy = join(dir, 'stale.tmp');
    mkdirSync(legacy, { recursive: true });
    utimesSync(legacy, new Date(0), new Date(0));
    const sessionArchives = new SessionArchiveLayout();
    assert.equal(sessionArchives.sweepTempFiles(dir), 0);
    assert.equal(existsSync(legacy), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('两个归档实例按各自时钟判断临时文件年龄', () => {
  const dir = tempDirOf();
  try {
    const file = join(dir, 'sessions.tmp');
    writeFileSync(file, 'pending');
    utimesSync(file, new Date(10_000), new Date(10_000));
    const recent = new SessionArchiveLayout(archiveFiles, () => 10_999);
    const old = new SessionArchiveLayout(archiveFiles, () => 11_000);
    assert.equal(recent.sweepTempFiles(dir, 1_000), 0);
    assert.equal(existsSync(file), true);
    assert.equal(old.sweepTempFiles(dir, 1_000), 1);
    assert.equal(existsSync(file), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
