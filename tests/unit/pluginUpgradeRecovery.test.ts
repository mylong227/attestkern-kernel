import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { PermissionGate } from '../../src/kernel/plugin/permissionGate.ts';
import type { PluginUpgradeJournal } from '../../src/kernel/plugin/pluginUpgradeJournal.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

let f: PluginUpgradeFixture;
beforeEach(() => { f = new PluginUpgradeFixture(); });
afterEach(async () => {
  vi.useRealTimers();
  await f.dispose();
});

/** 通过生产存储边界落盘每个外部操作的中断点，不替换恢复逻辑。 */
const interrupt = async (position: PluginUpgradeJournal['stage'] | 'between-renames' | 'between-data-renames'): Promise<void> => {
  const other = new PluginUpgradeFixture();
  try {
    await f.start({ permissions: ['rpc.register'] });
    await f.manager.disposeAll();
    other.write({ version: '2', dataVersion: 'v2' });
    await other.registry.install('demo');
    const previous = f.store.current('demo')!;
    const next = other.store.current('demo')!;
    const snapshot = f.store.artifacts.data(f.data);
    const migrated = new Map([['new.json', Buffer.from('123')]]);
    const record: PluginUpgradeJournal = {
      migratedSnapshot: f.store.artifacts.digest(migrated),
      previous, next, name: 'demo', stage: 'migration',
      hadData: true, dataSnapshot: f.store.artifacts.digest(snapshot),
    };
    f.store.save(record);
    const code = other.store.artifacts.read(other.store.directory('demo'));
    f.store.prepare(record, code, migrated);
    if (position === 'migration') return;
    f.store.save({ ...record, stage: 'stopping' });
    if (position === 'stopping') return;
    f.store.save({ ...record, stage: 'directory' });
    if (position === 'directory') return;
    if (position === 'between-renames') {
      renameSync(f.store.directory('demo'), join(dirname(f.pluginsDir), '.' + next.id + '.previous'));
      return;
    }
    f.store.replace(record);
    if (position === 'between-data-renames') {
      // 数据备份已经写好，但迁移副本还没有接管活动路径。
      renameSync(f.data, join(dirname(f.data), '.' + next.id + '.migrated'));
      return;
    }
    f.store.save({ ...record, stage: 'trust' });
    if (position === 'trust') return;
    f.store.grant('demo', next);
    f.store.save({ ...record, stage: 'activation' });
    if (position === 'activation') return;
    f.store.save({ ...record, stage: 'committed' });
  } finally {
    await other.dispose();
  }
};

for (const position of ['migration', 'stopping', 'directory', 'between-renames', 'between-data-renames', 'trust', 'activation', 'committed'] as const) {
  test(`R45-3 中断位置 ${position}，连续两次启动只有一个版本，迁移不重放`, async () => {
    await interrupt(position);
    assert.deepEqual(f.store.pending(), ['demo']);
    const committed = position === 'committed';
    for (let restart = 0; restart < 2; restart++) {
      const manager = f.createManager();
      assert.deepEqual(await f.load(manager), ['demo']);
      assert.deepEqual(await f.load(manager), []);
      assert.deepEqual(f.store.pending(), []);
      assert.deepEqual(manager.names(), ['demo']);
      assert.equal(manager.isStarted('demo'), true);
      assert.deepEqual(f.tools.list().map((item) => item.description), [committed ? '2' : '1']);
      assert.equal(manager.rpcMethods().length, committed ? 0 : 1);
      assert.equal(existsSync(join(f.data, 'old.json')), !committed);
      assert.equal(existsSync(join(f.data, 'new.json')), committed);
      assert.equal(f.store.current('demo')?.dataVersion, committed ? 'v2' : 'legacy');
      await manager.disposeAll();
      assert.deepEqual(manager.rpcMethods(), []);
      assert.deepEqual(f.tools.list(), []);
    }
  });
}

test('R45-5 旧权限在中断后已被宿主撤销，恢复文件也不能重新执行', async () => {
  await interrupt('activation');
  const denied = f.createManager(PermissionGate.denyAll());
  await assert.rejects(f.load(denied));
  assert.deepEqual(denied.names(), []);
  assert.deepEqual(f.tools.list(), []);
  assert.equal(f.imports.length, 1);
});

test('R45-3 升级日志和磁盘证据冲突时拒绝猜测或删除', async () => {
  await interrupt('trust');
  const path = join(f.pluginsDir, 'demo', 'index.js');
  writeFileSync(path, 'changed');
  await assert.rejects(f.load(), /隔离/u);
  assert.deepEqual(f.store.pending(), ['demo']);
  assert.equal(readFileSync(path, 'utf8'), 'changed');
  assert.equal(f.imports.length, 1);
});

test('R45-5 旧版卸载超时保留停机状态，不允许同时启用第二个实例', async () => {
  await f.start({}, 'effect() { return new Promise(resolve => setTimeout(resolve, 5000)); }');
  f.write({ version: '2' });
  const approval = f.approve(await f.preview());
  vi.useFakeTimers();
  const refused = assert.rejects(f.registry.upgrade('demo', f.manager, approval), /超时/u);
  await vi.advanceTimersByTimeAsync(2001);
  await refused;
  assert.equal(f.imports.length, 1);
  assert.equal(f.manager.isStarted('demo'), false);
  await assert.rejects(f.load(f.createManager()), /其他实例/u);
  await vi.advanceTimersByTimeAsync(5000);
  await f.manager.disposeAll();
});

test('R45-5 在途请求超时恢复接单，卸载后旧处理器失效', async () => {
  await f.start({ permissions: ['rpc.register'] }, `apply(ctx) {
    ctx.registerRpc('slow', async () => new Promise(resolve => setTimeout(() => resolve(1), 5000)));
  }`);
  const rpc = f.manager.rpcHandlerOf('slow')!;
  vi.useFakeTimers();
  const call = rpc({});
  assert.equal(f.manager.inspect('demo').inFlight, 1);
  const stopping = assert.rejects(f.manager.uninstall('demo'), /超时/u);
  await assert.rejects(rpc({}), /停止接收/u);
  await vi.advanceTimersByTimeAsync(2001);
  await stopping;
  assert.equal(f.manager.isStarted('demo'), true);
  await vi.advanceTimersByTimeAsync(5000);
  assert.equal(await call, 1);
  await f.manager.disposeAll();
  await assert.rejects(rpc({}));
});

test('R45-3 数据目录原本不存在时回滚不建立残留数据，原目录被替换时拒绝执行', async () => {
  await f.start();
  rmSync(f.data, { recursive: true });
  f.write({ version: '2' }, 'healthCheck() { return false; }');
  const approval = f.approve(await f.preview());
  await assert.rejects(f.registry.upgrade('demo', f.manager, approval), /健康/u);
  assert.equal(existsSync(f.data), false);
  mkdirSync(f.data);
  writeFileSync(join(f.data, 'unexpected.txt'), 'x');
  await assert.rejects(f.preview(), /格式或容量/u);
});

test('R45 写迁移副本中断，未完成的私有文件可以安全丢弃', async () => {
  await interrupt('migration');
  const parent = dirname(f.data);
  const scratch = readdirSync(parent).find(file => file.endsWith('.migrated'))!;
  writeFileSync(join(parent, scratch, 'new.json'), '{');
  assert.deepEqual(await f.load(), ['demo']);
  assert.equal(existsSync(join(parent, scratch)), false);
  assert.equal(f.store.current('demo')?.version, '1');
});

test('R45 激活后写入的数据在回退时单独留存，旧备份完整恢复', async () => {
  await interrupt('activation');
  writeFileSync(join(f.data, 'new.json'), '456');
  assert.deepEqual(await f.load(), ['demo']);
  const parent = dirname(f.data);
  const changed = readdirSync(parent).find(file => file.endsWith('.interrupted'))!;
  assert.equal(readFileSync(join(parent, changed, 'new.json'), 'utf8'), '456');
  assert.equal(readFileSync(join(f.data, 'old.json'), 'utf8'), '{"visits":3}');
  assert.deepEqual(f.store.pending(), []);
});
