import assert from 'node:assert/strict';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import type { FileSnapshotEntry } from '../../src/contracts/ports/tool/workspaceSnapshot/fileSnapshotEntry.ts';
import { BoundedFileObserver, ConditionalFileSet } from '../../src/kernel/util/api/fileAccess.ts';
import { WorkflowWriteSnapshot } from '../../src/kernel/autonomy/workflowWriteSnapshot.ts';

const workspace = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'conditional-restore-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const observer = new BoundedFileObserver();
  const files = new ConditionalFileSet(observer);
  const snapshot = (...entries: FileSnapshotEntry[]) => ({ root, entries });
  return { root, files, observer, snapshot };
};

// 在文件已读完、调用方尚未提交结果的边界安排另一个写者。读取仍走真实文件句柄。
const withWriter = (afterRead: (path: string) => void) => {
  const source = new BoundedFileObserver();
  return new ConditionalFileSet({
    digest: source.digest.bind(source),
    identity: source.identity.bind(source),
    read: async (path, stat, limit) => {
      const bytes = await source.read(path, stat, limit);
      afterRead(path);
      return bytes;
    },
  });
};

test('暂存区身份拒绝普通文件根、锁定索引、非独占索引和读取中变更', async () => {
  const { root, files } = workspace();
  const git = join(root, '.git');
  const index = join(git, 'index');
  const lock = join(git, 'index.lock');
  const file = join(root, 'file');
  writeFileSync(file, 'old');
  await assert.rejects(files.identity(file), /工作区根身份/);
  mkdirSync(git);
  const empty = await files.identity(root);
  writeFileSync(lock, '');
  await assert.rejects(files.identity(root), /正在写入/);
  rmSync(lock);
  linkSync(file, index);
  await assert.rejects(files.identity(root), /暂存区文件身份/);
  rmSync(index);
  writeFileSync(index, 'v1');
  assert.notEqual(await files.identity(root), empty);
  const competing = withWriter(path => writeFileSync(path, 'replaced'));
  await assert.rejects(competing.identity(root), /读取期间发生变化/);
  assert.equal(readFileSync(index, 'utf8'), 'replaced');
});

test('链接工作树拒绝无效、过长、多行或非独占指针，以及读入时身份变化', async () => {
  const { root, files, observer } = workspace();
  const git = join(root, '.git');
  for (const text of ['', 'gitdir: a\ngitdir: b', 'gitdir: a\0b', 'invalid', 'a'.repeat(4097)]) {
    writeFileSync(git, text);
    await assert.rejects(files.identity(root), { code: 'CONFLICT' });
  }
  writeFileSync(git, 'gitdir: ../ordinary\n');
  await assert.rejects(files.identity(root), /元数据不匹配/);
  const changed = vi.spyOn(observer, 'identity').mockReturnValueOnce('changed');
  await assert.rejects(files.identity(root), /已变化/);
  changed.mockRestore();
  linkSync(git, join(root, 'alias'));
  await assert.rejects(files.identity(root), /格式不符/);
});

test('链接工作树校验回指和公共目录，不能借其他仓库的索引确认回滚', async () => {
  const { root, files } = workspace();
  const metadata = join(root, 'repo', 'worktrees', 'demo');
  mkdirSync(metadata, { recursive: true });
  writeFileSync(join(root, '.git'), 'gitdir: repo/worktrees/demo\r\n');
  const back = join(metadata, 'gitdir');
  const common = join(metadata, 'commondir');
  writeFileSync(back, join(root, '.other'));
  await assert.rejects(files.identity(root), /元数据不匹配/);
  writeFileSync(back, join(root, '.git'));
  writeFileSync(common, '..');
  await assert.rejects(files.identity(root), /元数据不匹配/);
  rmSync(common);
  mkdirSync(common);
  await assert.rejects(files.identity(root), /格式不符/);
});

test('索引、目标文件无法完整读取时不得生成可用于回滚的凭据', async () => {
  const { root, observer, snapshot } = workspace();
  const refused = new ConditionalFileSet({
    identity: observer.identity.bind(observer), digest: observer.digest.bind(observer), read: async () => undefined,
  });
  writeFileSync(join(root, 'file'), 'external');
  await assert.rejects(refused.capture(root, snapshot({ relPath: 'file', content: 'old' })), /在读取期间被替换/);
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'index'), 'index');
  await assert.rejects(refused.identity(root), /暂存区不可读/);
});

test('快照根、身份、别名、父子重叠与编码异常都在写入前失败', async () => {
  const { root, files, snapshot } = workspace();
  const a = { relPath: 'a', content: null };
  const nested = { relPath: 'a/b', content: 'target' };
  await assert.rejects(files.capture(root, { root: join(root, 'other'), entries: [a] }), /根目录不匹配/);
  await assert.rejects(files.capture(root, { ...snapshot(a), workspaceIdentity: 'foreign' }), /自检查点以来/);
  await assert.rejects(files.capture(root, snapshot(a, { ...a, relPath: 'A' })), /重复或重叠/);
  await assert.rejects(files.capture(root, snapshot(a, nested)), /重叠回滚路径/);
  await assert.rejects(files.capture(root, snapshot(nested, a)), /重叠回滚路径/);
  await assert.rejects(files.capture(root, snapshot({ ...a, relPath: 'a/'.repeat(64) + 'b' })), /路径超过上限/);
  await assert.rejects(files.capture(root, snapshot({ ...a, content: '!', encoding: 'base64' })), /编码无效/);
  await assert.rejects(files.capture(root, { root, entries: Array<FileSnapshotEntry>(4097).fill(a) }), /条目超过上限/);
});

test('缺失目标也要计入单文件和累计恢复字节预算', async () => {
  const { root, files, snapshot } = workspace();
  const content = 'x'.repeat(ConditionalFileSet.MAX_FILE_BYTES);
  await assert.rejects(files.capture(root, snapshot({ relPath: 'x', content: content + '!' })), /目标超过读取上限/);
  const count = ConditionalFileSet.MAX_TOTAL_BYTES / ConditionalFileSet.MAX_FILE_BYTES;
  const entries = Array.from({ length: count }, (_, i) => ({ relPath: String(i), content }));
  await assert.rejects(files.capture(root, snapshot(...entries, { relPath: 'extra', content: '!' })), /内容超过读取上限/);
});

test('恢复日志必须逐项对应同一工作区和顺序，重放只提交尚未恢复的条目', () => {
  const { files, snapshot } = workspace();
  const first = { relPath: 'a', content: 'new' };
  const second = { relPath: 'b', content: 'kept' };
  const old = { ...first, content: 'old' };
  const current = snapshot(first, second);
  const target = snapshot(old, second);
  assert.throws(() => files.changes(current, current, snapshot(old)), /范围不一致/);
  assert.throws(() => files.changes(current, snapshot(second, first), target), /路径不匹配/);
  assert.deepEqual(files.changes(current, current, target), { expected: snapshot(first), target: snapshot(old) });
  assert.deepEqual(files.changes(target, current, target), { expected: snapshot(), target: snapshot() });
});

test('快照采集和替换期间索引变更或同文件重写，保留外部版本', async () => {
  const { root, files, snapshot } = workspace();
  const path = join(root, 'file');
  const index = join(root, '.git', 'index');
  mkdirSync(join(root, '.git'));
  writeFileSync(path, 'before');
  const target = snapshot({ relPath: 'file', content: 'restore' });
  const before = await files.capture(root, target);
  const prior = { ...before.files, identity: before.identity };
  const changingIndex = withWriter(file => {
    if (file === path) writeFileSync(index, 'changed');
  });
  await assert.rejects(changingIndex.capture(root, target), /身份已变更/);
  await assert.rejects(files.replace(root, target, prior), /暂存区发生变化/);
  rmSync(index);
  await assert.rejects(files.replace(root, target, { ...prior, entries: [] }), /范围或暂存区不匹配/);
  await assert.rejects(changingIndex.replace(root, target, prior), /暂存区身份不匹配/);
  assert.equal(readFileSync(path, 'utf8'), 'before');
  rmSync(index);
  const changingFile = withWriter(file => writeFileSync(file, 'external'));
  await assert.rejects(changingFile.replace(root, target, prior), /替换前文件已变更/);
  assert.equal(readFileSync(path, 'utf8'), 'external');
});

test('文件摘要拒绝目录、旧身份和多链接文件', async () => {
  const { root, observer } = workspace();
  const path = join(root, 'a');
  const info = (name: string) => lstatSync(name, { bigint: true });
  assert.equal(await observer.digest(root, info(root)), undefined);
  writeFileSync(path, 'original');
  const prior = info(path);
  writeFileSync(path, 'updated content');
  assert.equal(await observer.digest(path, prior), undefined);
  linkSync(path, join(root, 'b'));
  assert.equal(await observer.digest(path, info(path)), undefined);
});

test('不完整工作流写集拒绝回滚，后续合法记录不能恢复所有权', async () => {
  const { files, observer, snapshot } = workspace();
  const io = { files, observer };
  assert.equal(new WorkflowWriteSnapshot(snapshot(), [], io).revision(), undefined);
  const baseline = snapshot({ relPath: 'a', content: null });
  const valid = { path: 'a', before: null, after: null };
  for (const change of [{ ...valid, path: 'unknown' }, { ...valid, after: 'bad' }]) {
    const writes = new WorkflowWriteSnapshot(baseline, [], io);
    writes.recordWrite(change);
    writes.recordWrite(valid);
    assert.deepEqual(await writes.restore(), { restored: 0, skipped: [{ path: 'a', reason: 'conflict' }] });
  }
  const writes = new WorkflowWriteSnapshot(baseline, [], io);
  writes.observe([{ id: 'e', type: 'turn_verification', sessionId: 's', timestamp: '2026-01-01T00:00:00Z',
    payload: { changes: [{ path: 'a' }] } }]);
  assert.deepEqual(await writes.restore(), { restored: 0, skipped: [{ path: 'a', reason: 'conflict' }] });
});
