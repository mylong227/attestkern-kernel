/**
 * Wave2 / plugin worker：`WorkerCapabilityBroker` 的剩余能力面（补足既有 4 条判据）。
 *
 * 判据口径：临时工作区 + 真实 fs；**不触碰工作区外路径、不触发真实进程**。
 * 覆盖 fs.read 的四条 fail-closed 出口、fs.write 的形状/体积门、store 的 list/get/delete/越界值。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { WorkerCapabilityBroker } from '../../../../src/kernel/plugin/worker/workerCapabilityBroker.ts';

const tempDirs: string[] = [];

const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-e-broker-'));
  tempDirs.push(root);
  return root;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const workspaceBroker = (root: string): WorkerCapabilityBroker =>
  new WorkerCapabilityBroker(root, ['fs.read', 'fs.write', 'store.read', 'store.write']);

test('fs：未知 capability（如 net）⇒ UNAUTHORIZED_CAPABILITY', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'net', method: 'fetch', params: {} }),
    /UNAUTHORIZED_CAPABILITY: net\.fetch/u,
  );
});

test('fs：未知 method（如 unlink）⇒ UNAUTHORIZED_CAPABILITY', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'unlink', params: { path: 'a.txt' } }),
    /UNAUTHORIZED_CAPABILITY: fs\.unlink/u,
  );
});

test('fs.read：文件不存在 ⇒ UNAUTHORIZED_CAPABILITY（readCapped 的 not-exists 出口）', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: 'missing.txt' } }),
    /UNAUTHORIZED_CAPABILITY: 文件不存在/u,
  );
});

test('fs.read：工作区外路径（.. 段）在 WorkspaceGuard 处抛错并折叠为 UNAUTHORIZED', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: '../outside.txt' } }),
    /UNAUTHORIZED_CAPABILITY: 路径词法越界/u,
  );
});

test('fs.read：目录不是常规文件 ⇒ 拒绝', async () => {
  const root = rootOf();
  mkdirSync(join(root, 'folder'));
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: 'folder' } }),
    /UNAUTHORIZED_CAPABILITY: 目标不是常规文件/u,
  );
});

test('fs.read：超过 64 MiB 硬顶 ⇒ 拒绝（不整文件读入内存）', async () => {
  const root = rootOf();
  const target = join(root, 'huge.bin');
  writeFileSync(target, '');
  truncateSync(target, 64 * 1024 * 1024 + 1);
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: 'huge.bin' } }),
    /UNAUTHORIZED_CAPABILITY: 文件过大（超过 64 MiB，拒绝整文件读入内存）/u,
  );
});

test('fs.read：缺 path / 空 path ⇒ INVALID_FRAME', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: {} }),
    /INVALID_FRAME: fs\.read 缺少 path/u,
  );
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: '' } }),
    /INVALID_FRAME: fs\.read 缺少 path/u,
  );
});

test('fs.read：0 字节文件返回空文本（limit=0 不越界读）', async () => {
  const root = rootOf();
  writeFileSync(join(root, 'empty.txt'), '');
  const broker = workspaceBroker(root);
  const result = (await broker.call({
    capability: 'fs',
    method: 'read',
    params: { path: 'empty.txt' },
  })) as { readonly path: string; readonly text: string };
  assert.deepEqual(result, { path: 'empty.txt', text: '' });
});

test('fs.write：缺 text / 非字符串 / 超单次写入上限 ⇒ 拒绝', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'write', params: { path: 'a.txt' } }),
    /INVALID_FRAME: fs\.write 缺少 text 字符串/u,
  );
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'write', params: { path: 'a.txt', text: 42 } }),
    /INVALID_FRAME: fs\.write 缺少 text 字符串/u,
  );
  await assert.rejects(
    () =>
      broker.call({
        capability: 'fs',
        method: 'write',
        params: { path: 'a.txt', text: 'x'.repeat(1024 * 1024 + 1) },
      }),
    /UNAUTHORIZED_CAPABILITY: fs\.write 超过单次写入上限/u,
  );
});

test('fs.write：自动创建父目录并返回字节数', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  const result = (await broker.call({
    capability: 'fs',
    method: 'write',
    params: { path: 'nested/dir/a.txt', text: '中文' },
  })) as { readonly path: string; readonly bytes: number };
  assert.equal(result.path, 'nested/dir/a.txt');
  assert.equal(result.bytes, Buffer.byteLength('中文', 'utf8'));
});

test('store.list：目录不存在 ⇒ []；存在时只列 *.json 且排序去扩展名', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  assert.deepEqual(await broker.call({ capability: 'store', method: 'list', params: {} }), []);
  const storeDir = join(root, '.attestkern', 'plugin-store');
  mkdirSync(storeDir, { recursive: true });
  writeFileSync(join(storeDir, 'b.json'), '2');
  writeFileSync(join(storeDir, 'a.json'), '1');
  writeFileSync(join(storeDir, 'skip.txt'), 'x');
  assert.deepEqual(await broker.call({ capability: 'store', method: 'list', params: {} }), [
    'a',
    'b',
  ]);
});

test('store.get：缺失 key 返回 null；存在时返回 JSON 值', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  assert.equal(
    await broker.call({ capability: 'store', method: 'get', params: { key: 'nope' } }),
    null,
  );
  await broker.call({ capability: 'store', method: 'set', params: { key: 'k', value: { a: 1 } } });
  assert.deepEqual(
    await broker.call({ capability: 'store', method: 'get', params: { key: 'k' } }),
    { a: 1 },
  );
});

test('store.set：缺 value / 超单值上限 / 非法 key ⇒ 拒绝', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await assert.rejects(
    () => broker.call({ capability: 'store', method: 'set', params: { key: 'k' } }),
    /INVALID_FRAME: store\.set 缺少 value/u,
  );
  await assert.rejects(
    () =>
      broker.call({
        capability: 'store',
        method: 'set',
        params: { key: 'k', value: 'v'.repeat(262_145) },
      }),
    /UNAUTHORIZED_CAPABILITY: store\.set 超过单值上限/u,
  );
  await assert.rejects(
    () => broker.call({ capability: 'store', method: 'set', params: { key: 'bad key', value: 1 } }),
    /INVALID_FRAME: set 的 key 不合法/u,
  );
});

test('store.delete：删除确认；key 非法仍拒；未知方法拒绝', async () => {
  const root = rootOf();
  const broker = workspaceBroker(root);
  await broker.call({ capability: 'store', method: 'set', params: { key: 'k', value: 1 } });
  assert.deepEqual(
    await broker.call({ capability: 'store', method: 'delete', params: { key: 'k' } }),
    { key: 'k', deleted: true },
  );
  assert.equal(
    await broker.call({ capability: 'store', method: 'get', params: { key: 'k' } }),
    null,
  );
  await assert.rejects(
    () => broker.call({ capability: 'store', method: 'delete', params: { key: '' } }),
    /INVALID_FRAME: delete 的 key 不合法/u,
  );
  await assert.rejects(
    () => broker.call({ capability: 'store', method: 'clear', params: {} }),
    /UNAUTHORIZED_CAPABILITY: store\.clear/u,
  );
});

test('fs.write：缺 path ⇒ INVALID_FRAME；未声明 store 权限 ⇒ UNAUTHORIZED', async () => {
  const root = rootOf();
  const broker = new WorkerCapabilityBroker(root, ['fs.write']);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'write', params: { text: 'x' } }),
    /INVALID_FRAME: fs\.write 缺少 path/u,
  );
  const noStore = new WorkerCapabilityBroker(root, []);
  await assert.rejects(
    () => noStore.call({ capability: 'store', method: 'list', params: {} }),
    /UNAUTHORIZED_CAPABILITY: 插件未声明 store\.read/u,
  );
});
