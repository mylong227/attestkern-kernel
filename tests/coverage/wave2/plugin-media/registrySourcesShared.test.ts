/**
 * Wave2 / plugin：`RegistrySourcesShared` 的远程源与本地源。
 *
 * 判据口径：`node:https.get` 换成假 request/response（EventEmitter + 可编排 data/end），
 * 通过启动快照分别设置响应上限，不修改进程环境或发送真实请求。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const net = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  return {
    ...actual,
    get: (...args: unknown[]): unknown => net.get(...args),
  };
});

import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';

const limitKey = 'ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES';
const { RegistrySourcesShared } = await import(
  '../../../../src/kernel/plugin/registrySourcesShared.ts'
);
const { RegistryTransport } = await import('../../../../src/kernel/plugin/registryTransport.ts');
const { PluginRegistry } = await import('../../../../src/kernel/plugin/pluginRegistry.ts');

class FakeRequest extends EventEmitter {
  public destroyed = false;

  public destroy(error?: Error): void {
    this.destroyed = true;
    if (error !== undefined) {
      this.emit('error', error);
    }
  }
}

class FakeResponse extends EventEmitter {
  public statusCode: number | undefined;
  public readonly resume = vi.fn();
  public readonly destroy = vi.fn();

  public constructor(statusCode: number | undefined) {
    super();
    this.statusCode = statusCode;
  }

  public body(chunks: readonly string[]): void {
    for (const chunk of chunks) {
      this.emit('data', Buffer.from(chunk, 'utf8'));
    }
    this.emit('end');
  }
}

interface GetCall {
  readonly url: string;
  readonly options: { readonly timeout?: number };
}

const requestOf = (response: FakeResponse | undefined): FakeRequest => {
  const request = new FakeRequest();
  net.get.mockImplementationOnce((_url: string, _options: unknown, callback: (r: FakeResponse) => void) => {
    if (response !== undefined) {
      callback(response);
    }
    return request;
  });
  return request;
};

const lastGetCall = (): GetCall => {
  const call = net.get.mock.calls[net.get.mock.calls.length - 1];
  assert.ok(call !== undefined);
  return { url: call[0] as string, options: call[1] as GetCall['options'] };
};

const tempDirs: string[] = [];

const tempRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-e-registry-'));
  tempDirs.push(dir);
  return dir;
};

beforeEach(() => {
  net.get.mockReset();
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('注册表创建时确定响应上限，索引和安装包共用同一配置', async () => {
  const home = tempRoot();
  const url = 'https://registry.example/index.json';
  const payload = JSON.stringify({ plugins: [{ name: 'sample', version: '1', downloadUrl: url }] });
  const bytes = Buffer.byteLength(payload);
  const create = (value: string | undefined) => KernelEnv.withSnapshot(
    { [limitKey]: value },
    () => new PluginRegistry({ pluginsDir: join(home, 'plugins'), home, registryUrl: url, bundledPlugins: [] }),
  );
  const small = create(String(bytes - 1));
  const exact = create(String(bytes));
  const fetchIndex = async (registry: InstanceType<typeof PluginRegistry>): Promise<number> => {
    const response = new FakeResponse(200);
    requestOf(response);
    const search = registry.search();
    response.body([payload]);
    return (await search).length;
  };
  await KernelEnv.withSnapshot({ [limitKey]: '1' }, async () => {
    assert.deepEqual(await Promise.all([fetchIndex(small), fetchIndex(exact)]), [0, 1]);
    assert.equal(await fetchIndex(create(undefined)), 1);
    assert.equal(await fetchIndex(create('invalid')), 1);
  });
  const index = new FakeResponse(200);
  const bundle = new FakeResponse(200);
  requestOf(index);
  requestOf(bundle);
  const calls = net.get.mock.calls.length;
  const install = KernelEnv.withSnapshot({ [limitKey]: String(bytes + 1) }, () => exact.install('sample'));
  await vi.waitFor(() => assert.equal(net.get.mock.calls.length, calls + 1));
  index.body([payload]);
  await vi.waitFor(() => assert.equal(net.get.mock.calls.length, calls + 2));
  bundle.body([payload, 'x']);
  await assert.rejects(install, /下载过大/u);
  assert.equal(bundle.destroy.mock.calls.length, 1);
  assert.deepEqual(await exact.list(), []);
});

test('httpsJson：2xx + 合法 JSON ⇒ 解析结果；默认超时 5000ms', async () => {
  const response = new FakeResponse(200);
  requestOf(response);
  const pending = RegistrySourcesShared.httpsJson('https://registry.example/index.json');
  response.body(['{"a":1}']);
  assert.deepEqual(await pending, { a: 1 });
  assert.equal(lastGetCall().url, 'https://registry.example/index.json');
  assert.equal(lastGetCall().options.timeout, 5_000);
});

test('httpsJson：非 2xx ⇒ 响应异常（resume 掉响应体）', async () => {
  const response = new FakeResponse(503);
  requestOf(response);
  await assert.rejects(
    () => RegistrySourcesShared.httpsJson('https://registry.example/x'),
    /registry 响应异常: 503/u,
  );
  assert.equal(response.resume.mock.calls.length, 1);
});

test('httpsJson：statusCode 缺失按 0 处理', async () => {
  const response = new FakeResponse(undefined);
  requestOf(response);
  await assert.rejects(
    () => RegistrySourcesShared.httpsJson('https://registry.example/x'),
    /registry 响应异常: 0/u,
  );
});

test('httpsJson：响应超过上限（本测试压到 8 字节）⇒ 立即拒绝并 destroy', async () => {
  const response = new FakeResponse(200);
  requestOf(response);
  const pending = KernelEnv.withSnapshot({ [limitKey]: '8' }, () =>
    RegistrySourcesShared.httpsJson('https://registry.example/big'),
  );
  response.emit('data', Buffer.from('123456789', 'utf8'));
  await assert.rejects(() => pending, /registry 响应过大/u);
  assert.equal(response.destroy.mock.calls.length, 1);
});

test('httpsJson：非 JSON ⇒ 带原文的 fail-closed 错误', async () => {
  const response = new FakeResponse(200);
  requestOf(response);
  const pending = RegistrySourcesShared.httpsJson('https://registry.example/bad');
  response.body(['not-json']);
  await assert.rejects(() => pending, /registry 响应非 JSON: not-json|registry 响应非 JSON/u);
});

test('httpsJson：超时 / 连接错误分别以可读原因拒绝', async () => {
  const response = new FakeResponse(200);
  const request = requestOf(response);
  const pending = RegistrySourcesShared.httpsJson('https://registry.example/slow', 123);
  assert.equal(lastGetCall().options.timeout, 123);
  request.emit('timeout');
  await assert.rejects(() => pending, /registry 请求超时/u);
  assert.equal(request.destroyed, true);

  const failure = requestOf(new FakeResponse(200));
  const rejected = RegistrySourcesShared.httpsJson('https://registry.example/down');
  failure.emit('error', new Error('ECONNREFUSED'));
  await assert.rejects(() => rejected, /ECONNREFUSED/u);
});

test('两个传输实例各自限制累计字节，响应中断不会返回部分内容', async () => {
  const small = new RegistryTransport(2);
  const large = new RegistryTransport(3);
  const first = new FakeResponse(200);
  const second = new FakeResponse(200);
  requestOf(first);
  requestOf(second);
  const rejected = small.httpsBuffer('https://registry.example/first');
  const accepted = large.httpsBuffer('https://registry.example/second');
  first.body(['ab', 'c']);
  second.body(['ab', 'c']);
  await assert.rejects(rejected, /下载过大/u);
  assert.deepEqual(await accepted, Buffer.from('abc'));
  const interrupted = new FakeResponse(200);
  requestOf(interrupted);
  const pending = large.httpsJson('https://registry.example/index');
  interrupted.emit('data', Buffer.from('{}'));
  interrupted.emit('error', new Error('ECONNRESET'));
  await assert.rejects(pending, /ECONNRESET/u);
});

test('httpsBuffer：2xx ⇒ Buffer；默认超时 10000ms', async () => {
  const response = new FakeResponse(200);
  requestOf(response);
  const pending = RegistrySourcesShared.httpsBuffer('https://registry.example/pack.tgz');
  response.body(['ab', 'cd']);
  assert.deepEqual(await pending, Buffer.from('abcd'));
  assert.equal(lastGetCall().options.timeout, 10_000);
});

test('httpsBuffer：非 2xx ⇒ 下载失败（带 url 与状态码）', async () => {
  const response = new FakeResponse(404);
  requestOf(response);
  await assert.rejects(
    () => RegistrySourcesShared.httpsBuffer('https://registry.example/missing'),
    /下载失败: https:\/\/registry\.example\/missing \(404\)/u,
  );
  assert.equal(response.resume.mock.calls.length, 1);
});

test('httpsBuffer：statusCode 缺失按 0 处理', async () => {
  const response = new FakeResponse(undefined);
  requestOf(response);
  await assert.rejects(
    () => RegistrySourcesShared.httpsBuffer('https://registry.example/x'),
    /下载失败: https:\/\/registry\.example\/x \(0\)/u,
  );
});

test('httpsBuffer：超过上限 ⇒ 下载过大并 destroy', async () => {
  const response = new FakeResponse(200);
  requestOf(response);
  const pending = KernelEnv.withSnapshot({ [limitKey]: '8' }, () =>
    RegistrySourcesShared.httpsBuffer('https://registry.example/big'),
  );
  response.emit('data', Buffer.from('123456789', 'utf8'));
  await assert.rejects(() => pending, /下载过大/u);
  assert.equal(response.destroy.mock.calls.length, 1);
});

test('httpsBuffer：超时 / 连接错误分别拒绝', async () => {
  const request = requestOf(new FakeResponse(200));
  const pending = RegistrySourcesShared.httpsBuffer('https://registry.example/slow', 77);
  assert.equal(lastGetCall().options.timeout, 77);
  request.emit('timeout');
  await assert.rejects(() => pending, /下载超时/u);

  const failure = requestOf(new FakeResponse(200));
  const rejected = RegistrySourcesShared.httpsBuffer('https://registry.example/down');
  failure.emit('error', new Error('ENOTFOUND'));
  await assert.rejects(() => rejected, /ENOTFOUND/u);
});

test('本地源：readManifest 容错解析（坏 JSON/非对象 ⇒ 空对象，不抛）；safeReaddir 缺目录返回空', () => {
  const root = tempRoot();
  writeFileSync(join(root, 'plugin.json'), '{"name":"x","version":"1"}');
  writeFileSync(join(root, 'bad.json'), '{oops');
  writeFileSync(join(root, 'array.json'), '[1,2,3]');
  assert.deepEqual(RegistrySourcesShared.readManifest(join(root, 'plugin.json')), {
    name: 'x',
    version: '1',
  });
  // R4/p05-5：坏清单不再整批抛错——逐条容错（与 PluginLoader.readManifest 同口径）。
  assert.deepEqual(RegistrySourcesShared.readManifest(join(root, 'bad.json')), {});
  assert.deepEqual(RegistrySourcesShared.readManifest(join(root, 'array.json')), {});
  assert.deepEqual(RegistrySourcesShared.readManifest(join(root, 'missing.json')), {});
  assert.deepEqual(RegistrySourcesShared.readManifestText(join(root, 'bad.json')), '{oops');
  assert.equal(RegistrySourcesShared.readManifestText(join(root, 'missing.json')), undefined);
  assert.deepEqual(RegistrySourcesShared.parseManifest(undefined), {});
  assert.deepEqual(RegistrySourcesShared.safeReaddir(join(root, 'missing')), []);
  assert.deepEqual(RegistrySourcesShared.safeReaddir(root).sort(), ['array.json', 'bad.json', 'plugin.json']);
  assert.equal(RegistrySourcesShared.textOf(new Error('boom')), 'boom');
  assert.equal(RegistrySourcesShared.textOf('raw'), 'raw');
});

