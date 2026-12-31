/**
 * 覆盖补测：`src/kernel/core/checkpointManager.ts`。
 *
 * 既有用例钉了「快照 + 回滚 + 文件双回滚」主路径；本文件补：
 * - 白名单校验（sessionId / label 非法即抛，含换行清洗）；
 * - 每会话 label 上限与「复用既有 label 放行」；
 * - 回滚的三条 fail-closed（无索引 / label 不存在 / 载荷条数不符）；
 * - 缺省 label 回滚到最近一次；
 * - 进程级内存事件源的登记/注销（**按 owner 身份删除**，跨实例可见）；
 * - 文件快照保留策略：个数上限、字节上限、「至少留最新一个」、无快照条目跳过、
 *   文件缺失（stat 失败）与删除失败（目录占位）两条容错分支。
 *
 * 全部夹具走 `MemoryStorage` + 以 `attestkern-cov-r-` 前缀的临时 stateDir，不碰真实 home。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkspaceSnapshotPort } from '../../../../src/contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import { ErrorCode, AttestError } from '../../../../src/contracts/errors/attestError.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { CheckpointManager } from '../../../../src/kernel/adapters/storage/checkpointManager.ts';

const roots: string[] = [];

/** 建一个临时 stateDir。 */
const stateDirOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-r-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 造一条最小事件。 */
const eventOf = (id: string, sessionId: string): SessionEvent => ({
  id,
  type: 'system',
  sessionId,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { id },
});

/** 空快照端口（只关心落盘与保留策略，不还原工作区）。 */
const snapshotterOf = (): WorkspaceSnapshotPort => ({
  name: 'fake-snapshot',
  capture: async (root) => ({ root, entries: [] }),
  restore: async () => undefined,
});

test('snapshot：记录事件数 / 时间 / 文件快照标记，list 按时间升序', async () => {
  const storage = new MemoryStorage();
  await storage.save('s1', [eventOf('e1', 's1'), eventOf('e2', 's1')]);
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  const meta = await manager.snapshot('s1', 'cp1');
  assert.equal(meta.label, 'cp1');
  assert.equal(meta.eventCount, 2);
  assert.equal(meta.hasFileSnapshot, false);
  await manager.snapshot('s1', 'cp2');
  const listed = await manager.list('s1');
  assert.deepEqual(listed.map((entry) => entry.label), ['cp1', 'cp2']);
});

test('snapshot：同 label 覆盖（索引去重、不新增条目）', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await manager.snapshot('s1', 'cp');
  await storage.save('s1', [eventOf('e1', 's1')]);
  const second = await manager.snapshot('s1', 'cp');
  assert.equal(second.eventCount, 1);
  assert.deepEqual((await manager.list('s1')).map((entry) => entry.label), ['cp']);
});

test('白名单：sessionId / label 非法（路径穿越、超长、换行）立即抛错', () => {
  assert.throws(
    () => CheckpointManager.assertSafeCheckpointId('../escape', 'label'),
    /label 非法/u,
  );
  assert.throws(
    () => CheckpointManager.assertSafeCheckpointId('a'.repeat(65), 'sessionId'),
    /sessionId 非法/u,
  );
  assert.throws(
    () => CheckpointManager.assertSafeCheckpointId('bad\nlabel', 'label'),
    /label 非法（仅允许字母数字与 _ -，长度 1–64）：bad label/u,
  );
  assert.doesNotThrow(() => CheckpointManager.assertSafeCheckpointId('Ok_-09', 'label'));
});

test('snapshot：入参非法时在写任何存储之前就拒绝', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await assert.rejects(manager.snapshot('s', 'x/../y'), /label 非法/u);
  await assert.rejects(manager.snapshot('s/../t', 'cp'), /sessionId 非法/u);
  assert.deepEqual(await storage.load('checkpoint_index:'), []);
});

test('snapshot：每会话 label 数达上限 ⇒ 新 label 拒绝，复用既有 label 放行', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  for (let index = 0; index < CheckpointManager.MAX_LABELS_PER_SESSION; index += 1) {
    await manager.snapshot('s', `cp${String(index)}`);
  }
  await assert.rejects(manager.snapshot('s', 'one-more'), /检查点数量已达上限/u);
  const reused = await manager.snapshot('s', 'cp0');
  assert.equal(reused.label, 'cp0');
  assert.equal((await manager.list('s')).length, CheckpointManager.MAX_LABELS_PER_SESSION);
});

test('liveEvents：跨实例可见（工具侧实例也能看到 Agent 侧登记）；按 owner 身份注销', async () => {
  const storage = new MemoryStorage();
  const owner = new CheckpointManager(storage, { stateDir: stateDirOf() });
  const other = new CheckpointManager(storage, { stateDir: stateDirOf() });
  owner.registerLiveEvents('s-live', () => [eventOf('live-1', 's-live')]);
  // 另一实例打检查点：必须用进程级内存事件源（权威），而不是磁盘快照。
  const meta = await other.snapshot('s-live', 'cp');
  assert.equal(meta.eventCount, 1, '跨实例必须看到在跑会话的内存事件源');
  // 非 owner 注销不得删除登记。
  other.unregisterLiveEvents('s-live');
  assert.equal((await other.snapshot('s-live', 'cp2')).eventCount, 1);
  // owner 注销后回落到磁盘（空存储 ⇒ 0 条）。
  owner.unregisterLiveEvents('s-live');
  assert.equal((await other.snapshot('s-live', 'cp3')).eventCount, 0);
});

test('rollback：无检查点 ⇒ 抛「无可用检查点」', async () => {
  const manager = new CheckpointManager(new MemoryStorage(), { stateDir: stateDirOf() });
  await assert.rejects(manager.rollback('s'), /无可用检查点/u);
});

test('rollback：label 不存在 ⇒ 抛带 label 的错', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await manager.snapshot('s', 'cp1');
  await assert.rejects(manager.rollback('s', 'missing'), /无可用检查点: missing/u);
});

test('rollback：不传 label 时回滚到最近一次快照', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', [eventOf('e1', 's')]);
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await manager.snapshot('s', 'older');
  await new Promise((resolve) => setTimeout(resolve, 5));
  await storage.save('s', [eventOf('e1', 's'), eventOf('e2', 's')]);
  await manager.snapshot('s', 'newer');
  const target = await manager.rollback('s');
  assert.equal(target.label, 'newer');
  assert.equal((await storage.load('s')).length, 2);
});

test('rollback：载荷条数与索引不符 ⇒ 拒绝用残缺快照覆盖主会话', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', [eventOf('e1', 's'), eventOf('e2', 's')]);
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await manager.snapshot('s', 'cp');
  await storage.save('checkpoint:s:cp', []);
  await assert.rejects(manager.rollback('s', 'cp'), /检查点载荷缺失或损坏/u);
});

test('rollback：索引里的异形 payload 被丢弃（不参与选择）', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await manager.snapshot('s', 'cp');
  await storage.save('checkpoint_index:s', [
    { id: 'junk', type: 'system', sessionId: 's', timestamp: '2026-01-01T00:00:00.000Z', payload: { nope: true } },
  ]);
  await assert.rejects(manager.rollback('s'), /无可用检查点/u);
});

test('检查点大小写别名必须在写文件前拒绝，原标签仍可预览', async () => {
  const stateDir = stateDirOf();
  const manager = new CheckpointManager(new MemoryStorage(), {
    stateDir, workspaceRoot: stateDir, snapshotter: snapshotterOf(),
  });
  await manager.snapshot('s', 'Release');
  await assert.rejects(manager.snapshot('s', 'release'), { code: ErrorCode.CONFLICT });
  assert.equal((await manager.preview('s', 'Release')).label, 'Release');
  assert.deepEqual(readdirSync(join(stateDir, 's')), ['Release.files.json']);
});

test('仅大小写不同的会话目录不能覆盖其他会话的文件快照', async () => {
  const stateDir = stateDirOf();
  let content = 'first';
  const manager = new CheckpointManager(new MemoryStorage(), {
    stateDir, workspaceRoot: stateDir, snapshotter: {
      ...snapshotterOf(), capture: async root => ({ root, entries: [{ relPath: 'note', content }] }),
    },
  });
  await manager.snapshot('source', 'save');
  const sharesDirectory = existsSync(join(stateDir, 'Source'));
  content = 'second';
  const other = await manager.snapshot('Source', 'save');
  assert.equal(other.hasFileSnapshot, !sharesDirectory);
  assert.equal((await manager.preview('source', 'save')).label, 'save');
});

test('同毫秒发布及时间回退后仍按发布顺序回滚，重启后也能选中最新的同名覆盖', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  let stamp = '2026-12-31T00:00:10.000Z';
  const manager = new CheckpointManager(storage, { stateDir, now: () => stamp });
  const history = [eventOf('first', 's'), eventOf('second', 's')];
  await storage.save('s', history.slice(0, 1));
  await manager.snapshot('s', 'a');
  await storage.save('s', history);
  await manager.snapshot('s', 'b');
  assert.equal((await manager.rollback('s')).label, 'b');
  assert.deepEqual(await storage.load('s'), history);
  stamp = '2026-12-31T00:00:00.000Z';
  await manager.snapshot('s', 'a');
  const restart = new CheckpointManager(storage, { stateDir });
  assert.equal((await restart.preview('s')).label, 'a');
  assert.equal((await restart.rollback('s')).label, 'a');
});

test('回拨时钟不会淘汰刚发布的快照，随后捕获失败也保留最后一个文件版本', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  let tick = 10000;
  const options = { stateDir, workspaceRoot: stateDir, maxFileSnapshots: 1, now: () => new Date(tick--).toISOString() };
  const manager = new CheckpointManager(storage, { ...options, snapshotter: snapshotterOf() });
  await manager.snapshot('s', 'first');
  await manager.snapshot('s', 'last');
  assert.equal((await manager.preview('s')).label, 'last');
  const degraded = new CheckpointManager(storage, { ...options, snapshotter: {
    ...snapshotterOf(), capture: async () => { throw new AttestError(ErrorCode.CONFLICT, 'capture failed'); },
  } });
  assert.equal((await degraded.snapshot('s', 'partial')).hasFileSnapshot, false);
  assert.equal((await manager.preview('s', 'last')).label, 'last');
  assert.deepEqual(readdirSync(join(stateDir, 's')), ['last.files.json']);
  assert.deepEqual((await manager.list('s')).map(entry => entry.label).sort(), ['last', 'partial']);
});

test('prune：文件快照个数超上限 ⇒ 淘汰最旧（事件载荷保留）', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot: stateDir,
    snapshotter: snapshotterOf(),
    maxFileSnapshots: 2,
  });
  await manager.snapshot('s', 'cp1');
  await manager.snapshot('s', 'cp2');
  await manager.snapshot('s', 'cp3');
  const labels = (await manager.list('s')).map((entry) => entry.label);
  assert.deepEqual(labels, ['cp2', 'cp3']);
});

test('prune：总字节超预算 ⇒ 至少保留最新一个', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, {
    stateDir: stateDirOf(),
    workspaceRoot: 'C:\\attestkern-cov-r-ws',
    snapshotter: snapshotterOf(),
    maxFileSnapshots: 10,
    maxFileSnapshotBytes: 1,
  });
  await manager.snapshot('s', 'cp1');
  await manager.snapshot('s', 'cp2');
  await manager.snapshot('s', 'cp3');
  const labels = (await manager.list('s')).map((entry) => entry.label);
  assert.deepEqual(labels, ['cp3'], '单份超预算也必须留住当前检查点');
});

test('prune：无文件快照的条目跳过删除（纯事件检查点不受保留策略影响）', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const plain = new CheckpointManager(storage, { stateDir });
  await plain.snapshot('s', 'plain');
  const withFiles = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot: stateDir,
    snapshotter: snapshotterOf(),
    maxFileSnapshots: 1,
  });
  await withFiles.snapshot('s', 'cp1');
  await withFiles.snapshot('s', 'cp2');
  const labels = (await withFiles.list('s')).map((entry) => entry.label);
  assert.deepEqual(labels, ['plain', 'cp2'], '纯事件记录不占文件名额，只有 cp1 被淘汰');
  assert.deepEqual(readdirSync(join(stateDir, 's')), ['cp2.files.json']);
});

test('prune：快照文件缺失（stat 失败）按 0 字节计入，不阻断淘汰', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot: 'C:\\attestkern-cov-r-ws',
    snapshotter: snapshotterOf(),
    maxFileSnapshots: 2,
  });
  await manager.snapshot('s', 'cp1');
  // 删掉 cp1 的快照文件：该条目仍标记 hasFileSnapshot，但取大小必然失败。
  rmSync(join(stateDir, 's', 'cp1.files.json'), { force: true });
  await manager.snapshot('s', 'cp2');
  await manager.snapshot('s', 'cp3');
  assert.deepEqual((await manager.list('s')).map((entry) => entry.label), ['cp2', 'cp3']);
});

test('prune：删除快照文件失败只告警并保留索引（不静默丢历史）', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot: 'C:\\attestkern-cov-r-ws',
    snapshotter: snapshotterOf(),
    maxFileSnapshots: 1,
  });
  await manager.snapshot('s', 'cp1');
  // 用目录占住快照路径：rm(force) 对目录必然失败（Windows EPERM / POSIX EISDIR）。
  rmSync(join(stateDir, 's', 'cp1.files.json'), { force: true });
  mkdirSync(join(stateDir, 's', 'cp1.files.json'));
  await manager.snapshot('s', 'cp2');
  await manager.snapshot('s', 'cp3');
  assert.deepEqual((await manager.list('s')).map((entry) => entry.label), ['cp3']);
});

test('snapshot：文件快照写入失败 ⇒ 降级为纯事件检查点（不谎称已捕获）', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const failing: WorkspaceSnapshotPort = {
    name: 'failing',
    capture: async () => {
      throw new Error('capture 失败');
    },
    restore: async () => undefined,
  };
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot: 'C:\\attestkern-cov-r-ws',
    snapshotter: failing,
  });
  const meta = await manager.snapshot('s', 'cp');
  assert.equal(meta.hasFileSnapshot, false);
  assert.equal(meta.eventCount, 0);
});

test('rollback：带文件快照的检查点会读回快照文件并交给回滚日志', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', [eventOf('e1', 's')]);
  const restoreCalls: Array<{ readonly root: string; readonly entries: readonly unknown[] }> = [];
  const snapshotter: WorkspaceSnapshotPort = {
    name: 'recording',
    capture: async (root) => ({ root, entries: [] }),
    restore: async (root, snapshot) => {
      restoreCalls.push({ root, entries: snapshot.entries });
    },
  };
  const manager = new CheckpointManager(storage, {
    stateDir: stateDirOf(),
    workspaceRoot: stateDirOf(),
    snapshotter,
  });
  await manager.snapshot('s', 'cp');
  const target = await manager.rollback('s', 'cp');
  assert.equal(target.label, 'cp');
  assert.equal(restoreCalls.length, 1, '文件快照必须经快照端口还原');
});

test('recover：无回滚日志时为空操作（合法形态）', async () => {
  const manager = new CheckpointManager(new MemoryStorage(), { stateDir: stateDirOf() });
  await manager.recover('s');
  await assert.rejects(manager.recover('bad/id'), /sessionId 非法/u);
});

test('R4/p12-2：保留 label rollback-recovery 被拒（不得覆盖崩溃恢复影像）', async () => {
  const storage = new MemoryStorage();
  const manager = new CheckpointManager(storage, { stateDir: stateDirOf() });
  await assert.rejects(
    () => manager.snapshot('s', CheckpointManager.RECOVERY_JOURNAL_LABEL),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      assert.match(message, /checkpoint\.label\.reserved/u, '必须给机读码');
      assert.match(message, /保留名/u);
      return true;
    },
  );
  // 拒绝时不得落任何索引（fail-closed：一个字节都不写）。
  assert.deepEqual(await storage.load('checkpoint_index:s'), []);
  // 换普通 label 仍可正常打点。
  const meta = await manager.snapshot('s', 'cp');
  assert.equal(meta.label, 'cp');
});

test('R4/p12-3：快照文件半截 JSON ⇒ 读侧给 STORAGE_CORRUPT 机读码（不是裸 SyntaxError）', async () => {
  const storage = new MemoryStorage();
  await storage.save('s', [eventOf('e1', 's')]);
  const stateDir = stateDirOf();
  const workspaceRoot = stateDirOf();
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot,
    snapshotter: snapshotterOf(),
  });
  await manager.snapshot('s', 'cp');
  const snapshotPath = join(stateDir, 's', 'cp.files.json');
  // 模拟旧实现的撕裂写：留下半截 JSON。
  writeFileSync(snapshotPath, '{"root":"C:\\\\ws","entries":[', 'utf8');
  await assert.rejects(
    () => manager.rollback('s', 'cp'),
    (error: unknown) => {
      assert.ok(error instanceof AttestError, '必须是可分类错误');
      assert.equal(error.name, 'AttestError', '不得让裸 SyntaxError 冒泡');
      assert.equal(error.code, ErrorCode.STORAGE_CORRUPT);
      assert.match(error.message, /checkpoint\.snapshot\.corrupt/u);
      assert.match(error.message, /检查点文件快照损坏/u, '首要信息是「快照坏了」而不是解析器报错');
      assert.match(error.message, /事件回滚不受影响/u, '必须给出可行动结论');
      return true;
    },
  );
});

test('R4/p12-3：快照写入是原子的（同目录不留半截临时文件）', async () => {
  const storage = new MemoryStorage();
  const stateDir = stateDirOf();
  const workspaceRoot = stateDirOf();
  const manager = new CheckpointManager(storage, {
    stateDir,
    workspaceRoot,
    snapshotter: snapshotterOf(),
  });
  await manager.snapshot('s', 'cp');
  const files = readdirSync(join(stateDir, 's'));
  assert.deepEqual(files, ['cp.files.json'], `快照目录不得残留临时文件：${files.join(', ')}`);
  const parsed = JSON.parse(readFileSync(join(stateDir, 's', 'cp.files.json'), 'utf8')) as {
    readonly root: string;
  };
  assert.equal(typeof parsed.root, 'string', '落盘内容必须是完整 JSON');
});

test('positiveOr：非正 / 非有限选项回落默认值（构造不抛）', () => {
  const manager = new CheckpointManager(new MemoryStorage(), {
    stateDir: stateDirOf(),
    maxFileSnapshots: 0,
    maxFileSnapshotBytes: Number.POSITIVE_INFINITY,
  });
  assert.ok(manager instanceof CheckpointManager);
  assert.equal(CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOTS, 20);
  assert.equal(CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOT_BYTES, 256 * 1024 * 1024);
});
