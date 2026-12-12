/**
 * wave6 清扫 · 会话存档 GC（`maintenance/sessionGc.ts`）。
 *
 * 补齐既有 `maintenanceGc.test.ts` 未覆盖的出口：dry-run 全程不删、总量封顶的
 * 归档优先/最老优先删除、keepNewest 负数归零、目录不可读/被文件占据、附件候选是目录、
 * 超大会话日志（>64 MiB）保守视为「引用了全部附件」、多份日志引用同一附件。
 *
 * 全部在 `tmpdir()/attestkern-cov-w-` 独立目录内完成，受控时钟，不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import {
  closeSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { SessionGc } from '../../../../src/kernel/maintenance/sessionGc.ts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const roots: string[] = [];

/** 新建独立临时根（afterAll 统一清理）。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

/** 受控 mtime。 */
const touchAt = (path: string, atMs: number): void => {
  const seconds = atMs / 1000;
  utimesSync(path, seconds, seconds);
};

/** 判断路径是否仍存在。 */
const exists = (path: string): boolean => {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

test('SessionGc：dry-run 只报告不删除（组与附件都不动）', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const now = Date.now();
  const oldSession = join(sessions, 'sess_old.jsonl');
  const orphan = join(attachments, 'orphan.bin');
  writeFileSync(oldSession, '{"type":"user"}\n');
  writeFileSync(orphan, 'payload');
  touchAt(oldSession, now - 200 * DAY_MS);
  touchAt(orphan, now - 200 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024,
    dryRun: true,
    now,
  });

  assert.equal(report.dryRun, true);
  assert.equal(exists(oldSession), true, 'dry-run 不得删除会话');
  assert.equal(exists(orphan), true, 'dry-run 不得删除附件');
  assert.equal(report.deletedGroups.length, 1);
  assert.equal(report.deletedAttachments.length, 1);
  assert.ok(report.freedBytes > 0, 'dry-run 给出「将会释放」字节数');
});

test('SessionGc：总量封顶 —— 归档优先删、同目录最老优先，且不为负数', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const archive = join(sessions, 'archive');
  mkdirSync(archive, { recursive: true });
  const now = Date.now();
  const mainOld = join(sessions, 'main_old.jsonl');
  const mainNew = join(sessions, 'main_new.jsonl');
  const archived = join(archive, 'archived.jsonl');
  for (const path of [mainOld, mainNew, archived]) writeFileSync(path, 'x'.repeat(200));
  touchAt(mainOld, now - 3 * HOUR_MS);
  touchAt(mainNew, now - 1 * HOUR_MS);
  touchAt(archived, now - 2 * HOUR_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: -5,
    maxAgeMs: 365 * DAY_MS,
    maxBytes: 200,
    now,
  });

  assert.equal(exists(archived), false, '归档（冷存储）必须优先删除');
  assert.equal(exists(mainOld), false, '年龄相同口径下主目录最老先删');
  assert.equal(exists(mainNew), true, '回落到上限内即停（最新保留）');
  assert.ok(report.freedBytes >= 400);
  assert.ok(report.totalBytes >= report.freedBytes);
});

test('SessionGc：目录不存在 / 被普通文件占据 / 附件目录被文件占据都安全跳过', () => {
  const root = rootOf();
  const missing = join(root, 'never-created');
  const missingReport = SessionGc.run({ sessionsDir: missing, keepNewest: 0 });
  assert.equal(missingReport.groupsScanned, 0);
  assert.deepEqual(missingReport.deletedGroups, []);

  const asFile = join(root, 'sessions-is-a-file');
  writeFileSync(asFile, 'not a dir');
  const fileReport = SessionGc.run({ sessionsDir: asFile, keepNewest: 0 });
  assert.equal(fileReport.groupsScanned, 0, 'readdir 抛错即跳过该目录');

  const sessions = join(root, 'sessions-bad-attachments');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'attachments'), 'occupied by file');
  writeFileSync(join(sessions, 'sess.jsonl'), '{"type":"user"}\n');
  touchAt(join(sessions, 'sess.jsonl'), Date.now() - 200 * DAY_MS);
  const badAttachments = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024,
  });
  assert.deepEqual(badAttachments.deletedAttachments, [], '附件目录不可读时不得删任何东西');
});

test('SessionGc：附件候选是目录时不算附件；未被引用的年轻附件保留', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const now = Date.now();
  const nested = join(attachments, 'nested');
  mkdirSync(nested);
  const young = join(attachments, 'young.bin');
  writeFileSync(young, 'y');
  touchAt(nested, now - 200 * DAY_MS);
  touchAt(young, now - HOUR_MS);
  writeFileSync(join(sessions, 'sess.jsonl'), '{"type":"user"}\n');
  touchAt(join(sessions, 'sess.jsonl'), now - 200 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024 * 1024,
    now,
  });
  assert.equal(report.deletedAttachments.length, 0);
  assert.equal(exists(nested), true, '目录不是附件候选');
  assert.equal(exists(young), true, '未超龄的孤儿本轮回合不删（竞态窗口）');
});

test('SessionGc：超过 MAX_SCAN_BYTES 的会话日志保守视为引用全部附件', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const now = Date.now();
  const huge = join(sessions, 'huge.jsonl');
  const fd = openSync(huge, 'w');
  try {
    ftruncateSync(fd, SessionGc.MAX_SCAN_BYTES + 1);
  } finally {
    closeSync(fd);
  }
  const candidate = join(attachments, 'big-session-candidate.bin');
  writeFileSync(candidate, 'z');
  touchAt(huge, now - 400 * DAY_MS);
  touchAt(candidate, now - 400 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 1,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024,
    now,
  });
  assert.equal(exists(candidate), true, '日志太大读不了时宁可少删');
  assert.deepEqual(report.deletedAttachments, []);
});

test('SessionGc：多份存活日志引用同一附件时只记一次（去重分支）', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const now = Date.now();
  const shared = join(attachments, 'shared.png');
  writeFileSync(shared, 'img');
  touchAt(shared, now - 200 * DAY_MS);
  // 一份存活（新）与一份超龄（将被删）的日志都引用它——引用集在删除之后才扫描。
  writeFileSync(join(sessions, 'a.jsonl'), '{"path":"attachments/shared.png"}\n');
  writeFileSync(join(sessions, 'b.jsonl'), '{"path":"attachments/shared.png"}\n');
  touchAt(join(sessions, 'a.jsonl'), now - HOUR_MS);
  touchAt(join(sessions, 'b.jsonl'), now - 400 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024 * 1024,
    now,
  });
  assert.equal(exists(shared), true);
  assert.deepEqual(report.deletedAttachments, []);
  assert.equal(report.groupsScanned, 2);
});

test('SessionGc：归档目录被普通文件占据时采集与引用扫描都安全跳过', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'archive'), 'occupied by file');
  writeFileSync(join(sessions, 'sess.jsonl'), '{"type":"user"}\n');
  touchAt(join(sessions, 'sess.jsonl'), Date.now() - 400 * DAY_MS);
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const orphan = join(attachments, 'orphan.bin');
  writeFileSync(orphan, 'o');
  touchAt(orphan, Date.now() - 400 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024,
  });
  assert.equal(report.groupsScanned, 1, '归档目录不可读只跳过它');
  assert.equal(exists(orphan), false);
});

test('SessionGc：jsonl 本身删不掉（非空目录占位）时整组进 skipped 且附件仍被引用', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const now = Date.now();
  const fakeSession = join(sessions, 'blocked.jsonl');
  mkdirSync(fakeSession);
  writeFileSync(join(fakeSession, 'keep.txt'), 'x');
  touchAt(fakeSession, now - 400 * DAY_MS);
  const attachments = join(sessions, 'attachments');
  mkdirSync(attachments, { recursive: true });
  const orphan = join(attachments, 'orphan.bin');
  writeFileSync(orphan, 'o');
  touchAt(orphan, now - 400 * DAY_MS);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 90 * DAY_MS,
    maxBytes: 1024,
    now,
  });
  assert.ok(report.skipped.length > 0, '删除失败必须可见');
  // 2026-12-12 CR3：会话日志读不到（EISDIR/EBUSY/EPERM）不能当成「没有引用」——
  // 该日志仍存活且可能引用着附件；只有 ENOENT 才算无引用。
  assert.equal(exists(orphan), true, '会话日志读不到时不得把附件判成孤儿');
});
