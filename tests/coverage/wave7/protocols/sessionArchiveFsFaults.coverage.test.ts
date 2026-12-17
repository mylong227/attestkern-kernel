/**
 * wave7 / cov-x：SessionArchiveLayout 跨分区搬运的故障面。
 *
 * 本文件 **mock `node:fs`**：用受控的 `statfsSync` / `copyFileSync` 注入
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
import type { StatsFs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { SessionArchiveLayout } from '../../../../src/kernel/util/sessionArchiveLayout.ts';

/** 故障注入开关（mock 工厂与用例共享）。 */
const faults = vi.hoisted(() => ({
  statfs: 'ok' as 'ok' | 'throw' | 'full',
  corruptCopy: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    statfsSync: (path: string): StatsFs => {
      if (faults.statfs === 'throw') throw new Error('statfs 不可用');
      if (faults.statfs === 'full') {
        return { bavail: 0, bsize: 1 } as unknown as StatsFs;
      }
      return actual.statfsSync(path);
    },
    copyFileSync: (source: string, target: string, mode?: number): void => {
      actual.copyFileSync(source, target, mode);
      if (faults.corruptCopy) {
        // 同长度但内容不同：命中「大小相同、哈希不同」的校验分支。
        const original = actual.readFileSync(source);
        actual.writeFileSync(target, 'x'.repeat(original.length));
      }
    },
  };
});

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
  const move = vi.spyOn(SessionArchiveLayout, 'moveFile').mockReturnValue('missing');
  try {
    const main = SessionArchiveLayout.mainFileOf(dir, 'active');
    writeFileSync(main, 'active');
    assert.equal(SessionArchiveLayout.archive(dir, 'active'), 'missing');
    mkdirSync(SessionArchiveLayout.archiveDirOf(dir), { recursive: true });
    writeFileSync(SessionArchiveLayout.archivedFileOf(dir, 'saved'), 'archived');
    assert.equal(SessionArchiveLayout.restore(dir, 'saved'), 'missing');
    assert.equal(SessionArchiveLayout.ensureMain(dir, 'saved'), 'absent');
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
    faults.corruptCopy = true;
    assert.throws(
      () => SessionArchiveLayout.moveFile(src, dest, crossDeviceRename(src)),
      /跨分区复制校验失败/u,
    );
    assert.equal(existsSync(src), true);
    assert.equal(readFileSync(src, 'utf8'), 'hello');
  } finally {
    faults.corruptCopy = false;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moveFile：statfs 不可用时跳过空间预检，仍完成跨分区搬运', () => {
  const dir = tempDirOf();
  try {
    const src = join(dir, 'payload.txt');
    const dest = join(dir, 'out', 'payload.txt');
    writeFileSync(src, 'hello');
    faults.statfs = 'throw';
    assert.equal(SessionArchiveLayout.moveFile(src, dest, crossDeviceRename(src)), 'moved');
    assert.equal(readFileSync(dest, 'utf8'), 'hello');
    assert.equal(existsSync(src), false);
  } finally {
    faults.statfs = 'ok';
    rmSync(dir, { recursive: true, force: true });
  }
});

test('moveFile：目标分区空间不足时先失败，源文件原样保留', () => {
  const dir = tempDirOf();
  try {
    const src = join(dir, 'payload.txt');
    const dest = join(dir, 'out', 'payload.txt');
    writeFileSync(src, 'hello');
    faults.statfs = 'full';
    assert.throws(
      () => SessionArchiveLayout.moveFile(src, dest, crossDeviceRename(src)),
      /空间不足/u,
    );
    assert.equal(existsSync(src), true);
    assert.equal(existsSync(dest), false);
  } finally {
    faults.statfs = 'ok';
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cleanupInterrupted：历史重复清理读盘失败时只告警、不阻断归档主流程', () => {
  const dir = tempDirOf();
  try {
    writeFileSync(join(dir, 'src.jsonl'), 'payload');
    // 目标侧同名同路径在真实布局里是文件；传目录让 hashOf 读盘失败，验证 catch 兜底。
    const internals = SessionArchiveLayout as unknown as {
      cleanupInterrupted(source: string, destination: string): void;
    };
    internals.cleanupInterrupted(join(dir, 'src.jsonl'), dir);
    assert.equal(existsSync(join(dir, 'src.jsonl')), true, '清理失败不得删除源文件');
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
    assert.equal(SessionArchiveLayout.sweepTempFiles(dir), 0);
    assert.equal(existsSync(legacy), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
