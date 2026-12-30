/**
 * 工作流回滚快照留痕（R4/p09-4）。
 *
 * 缺陷：目录/通配符/越界写集被 `continue` 静默跳过（类文档承诺「跳过并留痕」），`restored`
 * 却是「处理过的条目数」——原本不存在且确实没被创建的文件也算 +1，日志读起来像回滚成功。
 *
 * 判据：跳过项如实入 `skipped`（带机读原因），`restored` 只计真正写回/删除的文件。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { WorkflowWriteSnapshotCapturer } from '../../src/kernel/autonomy/workflowWriteSnapshot/workflowWriteSnapshotCapturer.ts';
import { conditionalFileSet, BoundedFileObserver } from '../../src/kernel/util/api/fileAccess.ts';
import { WorkflowWrites } from '../fixtures/workflowWrites.ts';

const snapshots = new WorkflowWriteSnapshotCapturer(conditionalFileSet, new BoundedFileObserver());

const rootOf = (): string => mkdtempSync(join(tmpdir(), 'attestkern-wf-snapshot-'));

test('R4/p09-4：目录/通配符/越界写集如实入 skipped（带原因），不再静默跳过', async () => {
  const root = rootOf();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'a.ts'), 'original', 'utf8');
    const snapshot = await snapshots.capture(root, [
      'src',
      'src/*.ts',
      '../outside.ts',
      'a.ts',
    ]);
    assert.equal(snapshot.size, 1, '只有 a.ts 可快照');
    assert.deepEqual(
      snapshot.skipped.map((item) => item.reason).sort(),
      ['directory', 'outside-workspace', 'wildcard'],
    );
    assert.ok(
      snapshot.skipped.some(
        (item) => item.reason === 'wildcard' && item.path === 'src/*.ts',
      ),
      '通配符声明必须留痕（目录写法同理）',
    );
    const report = await snapshot.restore();
    assert.deepEqual(
      report.skipped.map((item) => item.reason).sort(),
      ['conflict', 'directory', 'outside-workspace', 'wildcard'],
      '捕获期跳过项必须原样出现在回滚报告里',
    );
    assert.equal(report.restored, 0, '写集不完整，整批保留');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('R4/p09-4：restored 只计真正恢复/删除的文件（不存在的条目不再虚高）', async () => {
  const root = rootOf();
  try {
    writeFileSync(join(root, 'kept.txt'), 'original', 'utf8');
    const missingOnly = await snapshots.capture(root, ['never-created.txt']);
    assert.equal(missingOnly.size, 1);
    // 步骤什么都没建：恢复应当「什么都不做」，不得计 restored（旧实现 +1）。
    assert.equal((await missingOnly.restore()).restored, 0, '原本不存在且未被创建 ⇒ 不计 restored');

    const snapshot = await snapshots.capture(root, ['kept.txt', 'never-created.txt']);
    // 步骤改了文件、新建了文件：两者都真正恢复。
    writeFileSync(join(root, 'kept.txt'), 'changed', 'utf8');
    writeFileSync(join(root, 'never-created.txt'), 'new', 'utf8');
    snapshot.recordWrite(WorkflowWrites.effect('kept.txt', 'original', 'changed'));
    snapshot.recordWrite(WorkflowWrites.effect('never-created.txt', null, 'new'));
    const restored = await snapshot.restore();
    assert.equal(restored.restored, 2);
    assert.equal(readFileSync(join(root, 'kept.txt'), 'utf8'), 'original');
    assert.equal(existsSync(join(root, 'never-created.txt')), false);
    assert.deepEqual(restored.skipped, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('R4/p09-4：单文件被替换如实入 skipped（restore-failed），整批停止', async () => {
  const root = rootOf();
  try {
    writeFileSync(join(root, 'good.txt'), 'original', 'utf8');
    writeFileSync(join(root, 'blocked.txt'), 'original', 'utf8');
    const snapshot = await snapshots.capture(root, ['good.txt', 'blocked.txt']);
    writeFileSync(join(root, 'good.txt'), 'changed', 'utf8');
    snapshot.recordWrite(WorkflowWrites.effect('good.txt', 'original', 'changed'));
    // 把目标路径换成目录 ⇒ writeFileSync 抛 EISDIR。
    rmSync(join(root, 'blocked.txt'), { force: true });
    mkdirSync(join(root, 'blocked.txt'), { recursive: true });
    const report = await snapshot.restore();
    assert.equal(report.restored, 0, '单项冲突时其他文件不回写');
    assert.ok(
      report.skipped.some(
        (item) => item.reason === 'restore-failed' && item.path.endsWith('blocked.txt'),
      ),
      '回滚失败必须留痕（旧实现只 catch 掉，什么也不说）',
    );
    assert.equal(readFileSync(join(root, 'good.txt'), 'utf8'), 'changed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('R4/p09-4：二进制内容按字节还原（不因留痕改造而回归）', async () => {
  const root = rootOf();
  try {
    const bytes = Buffer.from([0, 255, 1, 128]);
    writeFileSync(join(root, 'bin.dat'), bytes);
    const snapshot = await snapshots.capture(root, ['bin.dat']);
    writeFileSync(join(root, 'bin.dat'), 'text');
    snapshot.recordWrite(WorkflowWrites.effect('bin.dat', bytes, 'text'));
    assert.equal((await snapshot.restore()).restored, 1);
    assert.deepEqual(readFileSync(join(root, 'bin.dat')), bytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
