/**
 * wave7 / cov-x：`McpSdkProbe` 的协议版本声明解析与包版本定位的边界。
 *
 * 通过 mock 客户端包（非字符串版本 / 访问即抛）与 `node:module`（解析到过深路径）
 * 驱动「声明形态异常 → 空协议信息」「包定位失败 → undefined」两条防御路径；
 * 不实际加载 SDK 之外的任何外部进程。
 */
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  boom: false,
  versions: false,
  resolved: '',
}));
vi.mock('@modelcontextprotocol/server', () => ({ createMcpHandler: undefined }));

vi.mock('@modelcontextprotocol/client', () => {
  const client = {
    get SUPPORTED_PROTOCOL_VERSIONS(): unknown {
      return state.versions ? ['a', 1, null, 'b'] : 'not-an-array';
    },
  };
  Object.defineProperty(client, 'LATEST_PROTOCOL_VERSION', {
    get: (): unknown => {
      if (state.boom) throw new Error('client-module-boom');
      return state.versions ? 'b' : 42;
    },
  });
  return client;
});

vi.mock('node:module', () => ({
  createRequire: () => ({
    resolve: (): string => state.resolved,
  }),
}));

const { McpSdkProbe } = await import('../../../../src/protocols/mcpBridge/mcpSdkProbe.ts');

type ProbeInternals = {
  protocolOf(): Promise<{ readonly current?: string; readonly supported?: readonly string[] }>;
  versionOfPackage(packageName: string): string | undefined;
};

const internals = McpSdkProbe as unknown as ProbeInternals;

test('McpSdkProbe：保留当前版本，支持列表剔除非字符串条目', async () => {
  state.versions = true;
  try {
    assert.deepEqual(await internals.protocolOf(), { current: 'b', supported: ['a', 'b'] });
  } finally {
    state.versions = false;
  }
});

test('McpSdkProbe：版本声明不是字符串/数组时降级为空协议信息', async () => {
  state.boom = false;
  assert.deepEqual(await internals.protocolOf(), {});
});

test('McpSdkProbe：读取客户端包声明抛错时 fail-soft 返回空', async () => {
  state.boom = true;
  try {
    assert.deepEqual(await internals.protocolOf(), {});
  } finally {
    state.boom = false;
  }
});

test('McpSdkProbe：向上 8 级仍找不到同名 package.json 时返回 undefined', () => {
  state.resolved = join(
    tmpdir(),
    'attestkern-cov-x-probe',
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
    'g',
    'h',
    'i',
    'entry.js',
  );
  assert.equal(internals.versionOfPackage('@modelcontextprotocol/server'), undefined);
});
