/**
 * wave8 / cov-ab 清扫 · 插件与 worker 小件（临时目录 `attestkern-cov-ab-`）：
 *
 * - `SimpleWorker`：固定输出与任务回显两条口径；
 * - `BundleCodec.readFiles`：非 zip 头可读拒绝、zip-store 多条目往返；
 * - `PluginLoader.loadInstalledPlugins`：目录里缺清单的子目录跳过（不落注册）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { BUNDLE_MANIFEST_ENTRY, BundleCodec } from '../../../../src/kernel/plugin/bundleCodec.ts';
import { PluginLoader } from '../../../../src/kernel/plugin/pluginLoader.ts';
import { Zip } from '../../../../src/kernel/plugin/zip.ts';
import { SimpleWorker } from '../../../../src/kernel/worker/simpleWorker.ts';
import type { PluginManager } from '../../../../src/kernel/plugin/pluginManager.ts';
import type { WorkerRequest } from '../../../../src/contracts/ports/worker/worker.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-ab-plugin-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 只记录注册动作的插件管理器桩。 */
class ManagerStub {
  public readonly registered: string[] = [];

  public names(): readonly string[] {
    return this.registered;
  }

  public register(name: string): void {
    this.registered.push(name);
  }
}

const requestOf = (task: string): WorkerRequest => ({ task }) as WorkerRequest;

test('SimpleWorker：固定输出优先，缺省回显任务文本', async () => {
  const fixed = new SimpleWorker('demo', 'fixed output');
  assert.equal(fixed.name, 'demo');
  assert.equal((await fixed.run(requestOf('ignored'))).output, 'fixed output');

  const echo = new SimpleWorker('echo');
  const result = await echo.run(requestOf('do the thing'));
  assert.equal(result.ok, true);
  assert.match(result.output, /do the thing/u);
  assert.ok(result.durationMs >= 0);
});

test('BundleCodec：非 zip 头（无任何条目）给可读拒绝，不假成功', () => {
  const dir = makeTempDir();
  const file = join(dir, 'bad.ohb');
  writeFileSync(file, Buffer.alloc(64));
  const result = BundleCodec.readFiles(file);
  assert.equal(result.ok, false);
  assert.match(result.reason, /未找到 zip 本地文件头|不是合法的 \.ohb/u);
});

test('BundleCodec：zip-store 多条目往返读出原文', () => {
  const dir = makeTempDir();
  const file = join(dir, 'good.ohb');
  writeFileSync(
    file,
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('{"name":"demo"}', 'utf8') },
      { name: 'index.js', data: Buffer.from('export default 1;', 'utf8') },
    ]),
  );
  const result = BundleCodec.readFiles(file);
  assert.equal(result.ok, true);
  assert.equal(result.files?.get(BUNDLE_MANIFEST_ENTRY), '{"name":"demo"}');
  assert.equal(result.files?.get('index.js'), 'export default 1;');
});

test('BundleCodec：无中央目录的纯本地条目流按「读到末尾」成功', () => {
  const dir = makeTempDir();
  const file = join(dir, 'localonly.ohb');
  const zip = Zip.zipStore([
    { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('{"name":"demo"}', 'utf8') },
  ]);
  const centralAt = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(centralAt > 0);
  writeFileSync(file, zip.subarray(0, centralAt));
  const result = BundleCodec.readFiles(file);
  assert.equal(result.ok, true);
  assert.equal(result.files?.get(BUNDLE_MANIFEST_ENTRY), '{"name":"demo"}');
});

test('PluginLoader.loadInstalledPlugins：缺清单的子目录直接跳过', async () => {
  const dir = makeTempDir();
  mkdirSync(join(dir, 'no-manifest'), { recursive: true });
  const manager = new ManagerStub();
  const loaded = await PluginLoader.loadInstalledPlugins(
    manager as unknown as PluginManager,
    dir,
  );
  assert.deepEqual(loaded, []);
  assert.deepEqual(manager.registered, []);
});

