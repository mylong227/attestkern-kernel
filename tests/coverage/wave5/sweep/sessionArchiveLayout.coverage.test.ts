/**
 * wave5 sweep：`util/sessionArchiveLayout`（主目录 / archive 冷存储布局 + 搬迁保持不变量）。
 *
 * 全部落在 `attestkern-cov-t-` 临时目录；跨分区路径用注入的 `renameImpl` 模拟 EXDEV，
 * 不挂载真实分区、不跑子进程。
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  ARCHIVE_DIR_NAME,
  SessionArchiveLayout,
} from '../../../../src/kernel/util/sessionArchiveLayout.ts';

/** 临时目录夹具（前缀 `attestkern-cov-t-`）。 */
class TempArchive {
  public readonly dir: string;

  private constructor(dir: string) {
    this.dir = dir;
  }

  public static create(): TempArchive {
    return new TempArchive(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public main(sessionId: string, content: string): void {
    writeFileSync(SessionArchiveLayout.mainFileOf(this.dir, sessionId), content, 'utf8');
  }

  public archived(sessionId: string, content: string): void {
    const file = SessionArchiveLayout.archivedFileOf(this.dir, sessionId);
    mkdirSync(SessionArchiveLayout.archiveDirOf(this.dir), { recursive: true });
    writeFileSync(file, content, 'utf8');
  }

  public dispose(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

test('archiveLayout：路径规则（主目录 / archive / 会话 id 编码）', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.archiveDirOf(temp.dir), join(temp.dir, ARCHIVE_DIR_NAME));
    assert.match(SessionArchiveLayout.mainFileOf(temp.dir, 'sess-1'), /sess-1\.jsonl$/u);
    assert.match(
      SessionArchiveLayout.archivedFileOf(temp.dir, 'sess-1'),
      /archive[\\/]sess-1\.jsonl$/u,
    );
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：find / isArchived 的三种位置', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.find(temp.dir, 'missing'), undefined);
    assert.equal(SessionArchiveLayout.isArchived(temp.dir, 'missing'), false);

    temp.main('live', 'live');
    assert.equal(
      SessionArchiveLayout.find(temp.dir, 'live'),
      SessionArchiveLayout.mainFileOf(temp.dir, 'live'),
    );
    assert.equal(SessionArchiveLayout.isArchived(temp.dir, 'live'), false);

    temp.archived('cold', 'cold');
    assert.equal(
      SessionArchiveLayout.find(temp.dir, 'cold'),
      SessionArchiveLayout.archivedFileOf(temp.dir, 'cold'),
    );
    assert.equal(SessionArchiveLayout.isArchived(temp.dir, 'cold'), true);
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：archive 的 moved / noop / missing', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.archive(temp.dir, 'nope'), 'missing');

    temp.main('s1', 'payload');
    assert.equal(SessionArchiveLayout.archive(temp.dir, 's1'), 'moved');
    assert.equal(existsSync(SessionArchiveLayout.mainFileOf(temp.dir, 's1')), false);
    assert.equal(readFileSync(SessionArchiveLayout.archivedFileOf(temp.dir, 's1'), 'utf8'), 'payload');
    assert.equal(SessionArchiveLayout.archive(temp.dir, 's1'), 'noop');

    temp.archived('s2', 'only-archived');
    assert.equal(SessionArchiveLayout.archive(temp.dir, 's2'), 'noop');
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：restore 的 moved / noop / missing', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.restore(temp.dir, 'nope'), 'missing');

    temp.archived('s3', 'cold');
    assert.equal(SessionArchiveLayout.restore(temp.dir, 's3'), 'moved');
    assert.equal(readFileSync(SessionArchiveLayout.mainFileOf(temp.dir, 's3'), 'utf8'), 'cold');

    assert.equal(SessionArchiveLayout.restore(temp.dir, 's3'), 'noop');
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：moveFile 直接 rename / 源缺失 / 非 EXDEV 错误上抛', () => {
  const temp = TempArchive.create();
  try {
    const src = join(temp.dir, 'src.txt');
    const dest = join(temp.dir, 'sub', 'dest.txt');
    writeFileSync(src, 'data', 'utf8');
    assert.equal(SessionArchiveLayout.moveFile(src, dest), 'moved');
    assert.equal(readFileSync(dest, 'utf8'), 'data');
    assert.equal(SessionArchiveLayout.moveFile(join(temp.dir, 'gone.txt'), dest), 'missing');

    writeFileSync(src, 'again', 'utf8');
    const denied = (): void => {
      const error = new Error('access denied') as NodeJS.ErrnoException;
      error.code = 'EACCES';
      throw error;
    };
    assert.throws(() => SessionArchiveLayout.moveFile(src, dest, denied), /access denied/u);
    assert.equal(existsSync(src), true);
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：EXDEV 走复制 → 校验 → 原子改名 → 删源', () => {
  const temp = TempArchive.create();
  try {
    const src = join(temp.dir, 'src.txt');
    const dest = join(temp.dir, 'archive', 'dest.txt');
    writeFileSync(src, 'cross-device', 'utf8');
    let renameCalls = 0;
    const renameImpl = (from: string, to: string): void => {
      renameCalls += 1;
      if (renameCalls === 1) {
        const error = new Error('cross-device link') as NodeJS.ErrnoException;
        error.code = 'EXDEV';
        throw error;
      }
      const content = readFileSync(from, 'utf8');
      writeFileSync(to, content, 'utf8');
      rmSync(from, { force: true });
    };
    assert.equal(SessionArchiveLayout.moveFile(src, dest, renameImpl), 'moved');
    assert.equal(renameCalls, 2);
    assert.equal(existsSync(src), false);
    assert.equal(readFileSync(dest, 'utf8'), 'cross-device');
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：sweepTempFiles 清理过期 .tmp、保留新文件、容错非目录', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.sweepTempFiles(join(temp.dir, 'absent')), 0);

    mkdirSync(SessionArchiveLayout.archiveDirOf(temp.dir), { recursive: true });
    const oldTmp = join(temp.dir, 'old.tmp');
    const freshTmp = join(temp.dir, 'fresh.tmp');
    const keep = join(temp.dir, 'keep.jsonl');
    writeFileSync(oldTmp, 'old', 'utf8');
    writeFileSync(freshTmp, 'fresh', 'utf8');
    writeFileSync(keep, 'keep', 'utf8');
    const old = new Date(Date.now() - 7_200_000);
    utimesSync(oldTmp, old, old);
    mkdirSync(join(SessionArchiveLayout.archiveDirOf(temp.dir), 'sub.none'), { recursive: true });

    assert.equal(SessionArchiveLayout.sweepTempFiles(temp.dir), 1);
    assert.equal(existsSync(oldTmp), false);
    assert.equal(existsSync(freshTmp), true);
    assert.equal(existsSync(keep), true);

    const notDir = join(temp.dir, 'plain.txt');
    writeFileSync(notDir, 'x', 'utf8');
    assert.equal(SessionArchiveLayout.sweepTempFiles(notDir), 0);
  } finally {
    temp.dispose();
  }
});

test('archiveLayout：清理上次中断的重复（同大小删源 / 不同大小删目标）', () => {
  const same = TempArchive.create();
  try {
    same.main('dup', 'same');
    same.archived('dup', 'same');
    assert.equal(SessionArchiveLayout.archive(same.dir, 'dup'), 'noop');
    assert.equal(existsSync(SessionArchiveLayout.mainFileOf(same.dir, 'dup')), false);
    assert.equal(existsSync(SessionArchiveLayout.archivedFileOf(same.dir, 'dup')), true);
  } finally {
    same.dispose();
  }

  const different = TempArchive.create();
  try {
    different.main('dup', 'full-content');
    different.archived('dup', 'cut');
    assert.equal(SessionArchiveLayout.archive(different.dir, 'dup'), 'moved');
    const archived = readFileSync(
      SessionArchiveLayout.archivedFileOf(different.dir, 'dup'),
      'utf8',
    );
    assert.equal(archived, 'full-content');
    assert.equal(statSync(SessionArchiveLayout.archivedFileOf(different.dir, 'dup')).size, 12);
  } finally {
    different.dispose();
  }
});

test('archiveLayout：ensureMain 的 main / restored / absent', () => {
  const temp = TempArchive.create();
  try {
    assert.equal(SessionArchiveLayout.ensureMain(temp.dir, 'nope'), 'absent');
    temp.main('hot', 'hot');
    assert.equal(SessionArchiveLayout.ensureMain(temp.dir, 'hot'), 'main');
    temp.archived('cold', 'cold');
    assert.equal(SessionArchiveLayout.ensureMain(temp.dir, 'cold'), 'restored');
    assert.equal(existsSync(SessionArchiveLayout.mainFileOf(temp.dir, 'cold')), true);
    assert.equal(existsSync(SessionArchiveLayout.archivedFileOf(temp.dir, 'cold')), false);
  } finally {
    temp.dispose();
  }
});
