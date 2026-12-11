/**
 * Worker 能力 broker 判据（2026-11-13 二轮审查闭环 + M54 覆盖清偿）：
 * 能力白名单（store/fs 之外的 capability 一律拒）、权限声明门（UNAUTHORIZED_CAPABILITY）、
 * store 的 KV 往返与非法 key 拒绝。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { WorkerCapabilityBroker } from '../../src/kernel/plugin/worker/workerCapabilityBroker.ts';

const workspace = (): string => mkdtempSync(join(tmpdir(), 'attestkern-broker-'));

test('broker：未知 capability / 未知 method 一律 UNAUTHORIZED_CAPABILITY（白名单外即拒）', async () => {
  const root = workspace();
  const broker = new WorkerCapabilityBroker(root, ['fs.read']);
  await assert.rejects(
    () => broker.call({ capability: 'net', method: 'fetch', params: {} } as never),
    /UNAUTHORIZED_CAPABILITY: net/u,
  );
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'unlink', params: { path: 'x' } } as never),
    /UNAUTHORIZED_CAPABILITY: fs.unlink/u,
  );
  rmSync(root, { recursive: true, force: true });
});

test('broker：fs.write 无声明权限 ⇒ 拒绝；有权限 ⇒ 写后可读', async () => {
  const root = workspace();
  const readOnly = new WorkerCapabilityBroker(root, ['fs.read']);
  await assert.rejects(
    () => readOnly.call({ capability: 'fs', method: 'write', params: { path: 'a.txt', text: 'hi' } } as never),
    /UNAUTHORIZED_CAPABILITY/u,
  );
  const readWrite = new WorkerCapabilityBroker(root, ['fs.read', 'fs.write']);
  await readWrite.call({ capability: 'fs', method: 'write', params: { path: 'a.txt', text: 'hi' } } as never);
  const read = (await readWrite.call({
    capability: 'fs',
    method: 'read',
    params: { path: 'a.txt' },
  } as never)) as { readonly text: string };
  assert.equal(read.text, 'hi');
  rmSync(root, { recursive: true, force: true });
});

test('broker：store KV 往返 + 越界 key 拒绝（storeDir 内白名单语义）', async () => {
  const root = workspace();
  const broker = new WorkerCapabilityBroker(root, ['store.read', 'store.write']);
  await broker.call({ capability: 'store', method: 'set', params: { key: 'k1', value: 'v1' } } as never);
  const got = (await broker.call({
    capability: 'store',
    method: 'get',
    params: { key: 'k1' },
  } as never)) as string | null;
  assert.equal(got, 'v1');
  // 非法 key 形态（路径段）⇒ INVALID_FRAME。
  await assert.rejects(
    () => broker.call({ capability: 'store', method: 'get', params: { key: '../escape' } } as never),
    /INVALID_FRAME|UNAUTHORIZED/u,
  );
  rmSync(root, { recursive: true, force: true });
});

test('broker：fs.read 越界路径（.. 段）⇒ 拒绝（WorkspaceGuard 收口）', async () => {
  const root = workspace();
  const broker = new WorkerCapabilityBroker(root, ['fs.read']);
  await assert.rejects(
    () => broker.call({ capability: 'fs', method: 'read', params: { path: '../outside.txt' } } as never),
    /UNAUTHORIZED_CAPABILITY/u,
  );
  rmSync(root, { recursive: true, force: true });
});
