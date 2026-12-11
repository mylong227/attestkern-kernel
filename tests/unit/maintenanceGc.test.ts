/**
 * 单元测试：维护域（会话保留策略 / 临时产物清扫 / 会话目录单一事实源）。
 *
 * 判据全部落在真实文件系统上，但使用独立临时目录与受控时钟，避免依赖机器状态。
 */
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { SessionGc } from '../../src/kernel/maintenance/sessionGc.ts';
import { SessionStorageLocation } from '../../src/kernel/maintenance/sessionStorageLocation.ts';
import { TmpSweep } from '../../src/kernel/maintenance/tmpSweep.ts';

const HOUR_MS = 60 * 60 * 1000;

/** 造一个独立临时根，退出时删除。 */
const withTempRoot = (run: (root: string) => void): void => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-maintenance-'));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

/** 把路径 mtime 设为指定时刻。 */
const touchAt = (path: string, atMs: number): void => {
  const seconds = atMs / 1000;
  utimesSync(path, seconds, seconds);
};

test('session-storage-location: ATTESTKERN_SESSIONS_DIR 优先，显式相对路径按工作区解析', () => {
  const previous = process.env[SessionStorageLocation.ENV_DIR];
  try {
    process.env[SessionStorageLocation.ENV_DIR] = join(tmpdir(), 'attestkern-custom-sessions');
    assert.equal(
      SessionStorageLocation.defaultDir(),
      join(tmpdir(), 'attestkern-custom-sessions'),
      '环境变量必须覆盖用户级缺省目录',
    );
    assert.equal(
      SessionStorageLocation.resolve(process.cwd(), 'sessions'),
      join(process.cwd(), 'sessions'),
      '显式相对路径必须按工作区解析',
    );
  } finally {
    if (previous === undefined) {
      delete process.env[SessionStorageLocation.ENV_DIR];
    } else {
      process.env[SessionStorageLocation.ENV_DIR] = previous;
    }
  }
});

test('tmp-sweep: 只删本仓前缀且超龄的条目，fresh/非本仓条目保留', () => {
  withTempRoot((root) => {
    const old = join(root, 'attestkern-old');
    const fresh = join(root, 'attestkern-fresh');
    const foreign = join(root, 'other-old');
    mkdirSync(old);
    mkdirSync(fresh);
    mkdirSync(foreign);
    const now = Date.now();
    touchAt(old, now - 2 * HOUR_MS);
    touchAt(fresh, now - HOUR_MS / 2);
    touchAt(foreign, now - 2 * HOUR_MS);

    const dry = TmpSweep.run({
      tmpDir: root,
      olderThanMs: HOUR_MS,
      dryRun: true,
      now,
    });
    assert.deepEqual(dry.matched, [old]);
    assert.equal(dry.removed, 0);
    assert.equal(statSync(old).isDirectory(), true, 'dry-run 不得删除');

    const actual = TmpSweep.run({ tmpDir: root, olderThanMs: HOUR_MS, now });
    assert.equal(actual.removed, 1);
    assert.throws(() => statSync(old));
    assert.equal(statSync(fresh).isDirectory(), true);
    assert.equal(statSync(foreign).isDirectory(), true);
  });
});

test('session-gc: 保护最新会话组、按年龄淘汰旧组并回收孤儿附件', () => {
  withTempRoot((root) => {
    const sessions = join(root, 'sessions');
    const attachments = join(sessions, 'attachments');
    mkdirSync(attachments, { recursive: true });
    const now = Date.now();
    const oldSession = join(sessions, 'sess_old.jsonl');
    const newSession = join(sessions, 'sess_new.jsonl');
    writeFileSync(oldSession, '{"type":"user"}\n');
    writeFileSync(newSession, '{"type":"user","payload":{"path":"attachments/used.png"}}\n');
    writeFileSync(join(sessions, 'sess_old.jsonl.summary.json'), '{}');
    const orphan = join(attachments, 'orphan.png');
    const used = join(attachments, 'used.png');
    writeFileSync(orphan, 'x');
    writeFileSync(used, 'y');
    for (const path of [
      oldSession,
      join(sessions, 'sess_old.jsonl.summary.json'),
      orphan,
      used,
    ]) {
      touchAt(path, now - 2 * HOUR_MS);
    }
    touchAt(newSession, now - 1 * HOUR_MS);

    const report = SessionGc.run({
      sessionsDir: sessions,
      keepNewest: 1,
      maxAgeMs: HOUR_MS,
      maxBytes: 1024 * 1024,
      now,
    });

    assert.equal(statSync(newSession).isFile(), true, '最新一组必须受 keepNewest 保护');
    assert.throws(() => statSync(oldSession), '超龄旧组必须删除');
    assert.equal(statSync(used).isFile(), true, '仍被存活会话引用的附件不得删除');
    assert.throws(() => statSync(orphan), '未被引用且超龄的附件必须删除');
    assert.ok(report.deletedGroups.some((path) => path.endsWith('sess_old.jsonl')));
    assert.ok(report.deletedAttachments.some((path) => path.endsWith('orphan.png')));
    assert.ok(report.freedBytes > 0);
  });
});

test('session-gc: 归档里未超龄的组不得让主目录的超龄组漏删（跨目录不能提前 break）', () => {
  withTempRoot((root) => {
    const sessions = join(root, 'sessions');
    const archive = join(sessions, 'archive');
    mkdirSync(archive, { recursive: true });
    const now = Date.now();
    const day = 24 * HOUR_MS;
    const oldMain = join(sessions, 'sess_old_main.jsonl');
    const archiveFresh = join(archive, 'sess_archived_recent.jsonl');
    writeFileSync(oldMain, '{"type":"user"}\n');
    writeFileSync(archiveFresh, '{"type":"user"}\n');
    touchAt(oldMain, now - 100 * day);
    touchAt(archiveFresh, now - 80 * day);

    const report = SessionGc.run({
      sessionsDir: sessions,
      keepNewest: 0,
      maxAgeMs: 90 * day,
      maxBytes: 1024 * 1024 * 1024,
      now,
    });

    assert.throws(() => statSync(oldMain), '主目录里超龄的旧会话必须被删（不得被归档首条截断）');
    assert.equal(statSync(archiveFresh).isFile(), true, '归档里未超龄的组仍须保留');
    assert.ok(report.deletedGroups.some((path) => path.endsWith('sess_old_main.jsonl')));
  });
});

test('session-gc: sidecar 删不掉时不删 jsonl（否则残留 sidecar 对后续 GC 永久不可见）', () => {
  withTempRoot((root) => {
    const sessions = join(root, 'sessions');
    mkdirSync(sessions, { recursive: true });
    const now = Date.now();
    const day = 24 * HOUR_MS;
    const session = join(sessions, 'sess_locked.jsonl');
    writeFileSync(session, '{"type":"user"}\n');
    // 用一个**目录**占住 sidecar 路径：rmSync(非空目录) 会抛 EISDIR/EPERM，模拟「被占用删不掉」。
    const sidecarDir = `${session}.summary.json`;
    mkdirSync(sidecarDir);
    writeFileSync(join(sidecarDir, 'keep.txt'), 'x');
    touchAt(session, now - 200 * day);
    touchAt(sidecarDir, now - 200 * day);

    const first = SessionGc.run({
      sessionsDir: sessions,
      keepNewest: 0,
      maxAgeMs: 90 * day,
      maxBytes: 1024 * 1024 * 1024,
      now,
    });
    assert.ok(first.skipped.length > 0, '删不掉的组必须进 skipped（可见）');
    assert.equal(statSync(session).isFile(), true, 'sidecar 没删掉就不得删 jsonl（否则余下 sidecar 不可见）');

    const second = SessionGc.run({
      sessionsDir: sessions,
      keepNewest: 0,
      maxAgeMs: 90 * day,
      maxBytes: 1024 * 1024 * 1024,
      now,
    });
    assert.ok(second.skipped.length > 0, '下一轮必须还能看见并在报告里暴露同一组（不是永久不可见）');
  });
});
