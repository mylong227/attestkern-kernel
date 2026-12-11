/**
 * 域 B 覆盖补测：`SessionArchiveLayout`（`util/sessionArchiveLayout.ts`）。
 *
 * 归档是「把文件真挪走」的冷存储：本判据钉住四条不变量——
 * ① 任意时刻文件只在主目录或 `archive/` 之一（挪动是 rename）；
 * ② 跨分区（EXDEV）退化为「复制 → 校验 → 目标目录内原子改名 → 删源」；
 * ③ 上一次搬运被打断留下的重复（两边都有）按大小判定清掉多余的一份；
 * ④ 续聊已归档会话前 `ensureMain` 先把文件挪回来，避免历史被劈成两半。
 *
 * 隔离：所有存档目录都在 `attestkern-cov-b-` 临时根下。
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { SessionArchiveLayout } from '../../../src/kernel/util/sessionArchiveLayout.ts';

/** 每个用例独立的临时根（`attestkern-cov-b-` 前缀）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 新建一个存档主目录。 */
const dirOf = (): string => mkdtempSync(join(root, 'sessions-'));

/** 在指定路径写内容（自动建父目录）。 */
const writeAt = (file: string, content: string): string => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content, 'utf8');
  return file;
};

test('路径规则：archive 子目录 + 主/归档文件路径同源（含 Windows 非法字符编码）', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.archiveDirOf(dir), join(dir, 'archive'));
  assert.equal(
    SessionArchiveLayout.mainFileOf(dir, 'sess_1'),
    join(dir, 'sess_1.jsonl'),
  );
  assert.equal(
    SessionArchiveLayout.archivedFileOf(dir, 'sess_1'),
    join(dir, 'archive', 'sess_1.jsonl'),
  );
  const odd = SessionArchiveLayout.mainFileOf(dir, 'checkpoint:s1:label');
  assert.equal(basename(odd).includes(':'), false, '含冒号的合成 id 必须编码成可落盘文件名');
});

test('find / isArchived：主目录优先，其次归档目录；两处都没有返回 undefined', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.find(dir, 's1'), undefined);
  assert.equal(SessionArchiveLayout.isArchived(dir, 's1'), false);

  const archived = writeAt(SessionArchiveLayout.archivedFileOf(dir, 's1'), 'archived');
  assert.equal(SessionArchiveLayout.find(dir, 's1'), archived);
  assert.equal(SessionArchiveLayout.isArchived(dir, 's1'), true);

  const main = writeAt(SessionArchiveLayout.mainFileOf(dir, 's1'), 'main');
  assert.equal(SessionArchiveLayout.find(dir, 's1'), main, '主目录优先（即使归档里也有一份）');
});

test('archive：缺失 → missing；有文件 → moved（真挪走）；再归档 → noop', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.archive(dir, 'missing'), 'missing');

  const main = writeAt(SessionArchiveLayout.mainFileOf(dir, 's1'), 'hello');
  assert.equal(SessionArchiveLayout.archive(dir, 's1'), 'moved');
  assert.equal(existsSync(main), false, '归档后主目录必须没有该文件（否则归档不是一件真事）');
  assert.equal(
    readFileSync(SessionArchiveLayout.archivedFileOf(dir, 's1'), 'utf8'),
    'hello',
  );

  assert.equal(SessionArchiveLayout.archive(dir, 's1'), 'noop');
});

test('restore：缺失 → missing；归档中 → moved（挪回）；本就在主目录 → noop', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.restore(dir, 'missing'), 'missing');

  writeAt(SessionArchiveLayout.mainFileOf(dir, 's1'), 'hello');
  assert.equal(SessionArchiveLayout.restore(dir, 's1'), 'noop', '本就在主目录');

  SessionArchiveLayout.archive(dir, 's1');
  assert.equal(SessionArchiveLayout.restore(dir, 's1'), 'moved');
  assert.equal(readFileSync(SessionArchiveLayout.mainFileOf(dir, 's1'), 'utf8'), 'hello');

  writeAt(SessionArchiveLayout.archivedFileOf(dir, 's2'), 'x');
  assert.equal(SessionArchiveLayout.restore(dir, 's2'), 'moved');
});

test('archive：上一次搬运被打断（两边都有且大小相同）⇒ 清掉主目录那份并保持 noop', () => {
  const dir = dirOf();
  writeAt(SessionArchiveLayout.mainFileOf(dir, 's1'), 'same');
  writeAt(SessionArchiveLayout.archivedFileOf(dir, 's1'), 'same');
  assert.equal(SessionArchiveLayout.archive(dir, 's1'), 'noop');
  assert.equal(existsSync(SessionArchiveLayout.mainFileOf(dir, 's1')), false);
  assert.equal(existsSync(SessionArchiveLayout.archivedFileOf(dir, 's1')), true);
});

test('archive：两边都有但大小不同 ⇒ 半截的目标侧被删，源侧完整挪过去', () => {
  const dir = dirOf();
  writeAt(SessionArchiveLayout.mainFileOf(dir, 's1'), 'complete-content');
  writeAt(SessionArchiveLayout.archivedFileOf(dir, 's1'), 'trunc');
  assert.equal(SessionArchiveLayout.archive(dir, 's1'), 'moved');
  assert.equal(
    readFileSync(SessionArchiveLayout.archivedFileOf(dir, 's1'), 'utf8'),
    'complete-content',
    '目标侧的半截副本不得留下（否则归档内容被静默截断）',
  );
});

test('moveFile：源不存在 → missing；非 EXDEV 的 rename 失败原样上抛', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.moveFile(join(dir, 'absent'), join(dir, 'x')), 'missing');
  const src = writeAt(join(dir, 'src.txt'), 'a');
  assert.throws(() =>
    SessionArchiveLayout.moveFile(src, join(dir, 'out', 'dst.txt'), () => {
      throw new Error('EACCES: permission denied');
    }),
  );
});

test('moveFile：EXDEV ⇒ 复制 + 校验后删源（文件只在目标侧，内容一致）', () => {
  const dir = dirOf();
  const src = writeAt(join(dir, 'src.jsonl'), 'payload');
  const dest = join(dir, 'archive', 'dst.jsonl');
  let calls = 0;
  const renameImpl = (from: string, to: string): void => {
    calls += 1;
    if (calls === 1) {
      const error = new Error('EXDEV: cross-device link not permitted') as NodeJS.ErrnoException;
      error.code = 'EXDEV';
      throw error;
    }
    renameSync(from, to);
  };
  assert.equal(SessionArchiveLayout.moveFile(src, dest, renameImpl), 'moved');
  assert.equal(existsSync(src), false, '复制校验通过后必须删源');
  assert.equal(readFileSync(dest, 'utf8'), 'payload');
  assert.equal(statSync(dest).size, 'payload'.length);
  assert.ok(calls >= 2, '跨分区回退必须走「临时文件 → 目标目录内改名」两步');
});

test('sweepTempFiles：只删超龄的 .tmp（主目录与 archive 都扫），返回清理数', () => {
  const dir = dirOf();
  const archive = SessionArchiveLayout.archiveDirOf(dir);
  mkdirSync(archive, { recursive: true });
  const oldMain = join(dir, 'a.jsonl.1.tmp');
  const freshMain = join(dir, 'b.jsonl.2.tmp');
  const oldArchive = join(archive, 'c.jsonl.3.tmp');
  const keep = join(dir, 'd.jsonl');
  for (const file of [oldMain, freshMain, oldArchive, keep]) writeAt(file, 'x');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(oldMain, old, old);
  utimesSync(oldArchive, old, old);

  assert.equal(SessionArchiveLayout.sweepTempFiles(dir), 2);
  assert.equal(existsSync(oldMain), false);
  assert.equal(existsSync(oldArchive), false);
  assert.equal(existsSync(freshMain), true, '刚创建的临时文件可能属于在跑的搬运，不能删');
  assert.equal(existsSync(keep), true, '非 .tmp 文件一律不动');
});

test('sweepTempFiles：目录不存在时返回 0（不抛错）', () => {
  assert.equal(SessionArchiveLayout.sweepTempFiles(join(root, 'absent')), 0);
});

test('ensureMain：主目录已在 → main；仅归档有 → restored；两处都没有 → absent', () => {
  const dir = dirOf();
  assert.equal(SessionArchiveLayout.ensureMain(dir, 's1'), 'absent');

  writeAt(SessionArchiveLayout.archivedFileOf(dir, 's2'), 'archived');
  assert.equal(SessionArchiveLayout.ensureMain(dir, 's2'), 'restored');
  assert.equal(existsSync(SessionArchiveLayout.mainFileOf(dir, 's2')), true);

  writeAt(SessionArchiveLayout.mainFileOf(dir, 's3'), 'main');
  assert.equal(SessionArchiveLayout.ensureMain(dir, 's3'), 'main');
});
