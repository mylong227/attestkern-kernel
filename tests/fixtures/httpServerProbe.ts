import assert from 'node:assert/strict';
import { vi } from 'vitest';

const http = await vi.importActual<typeof import('node:http')>('node:http');
const createServer = vi.fn(http.createServer);

/** 保留真实 HTTP 服务和事件监听，只在每个隔离的测试文件中记录创建结果。 */
export const httpProbe = {
  module: { ...http, default: { ...http, createServer }, createServer },
  get server(): import('node:http').Server {
    const result = createServer.mock.results.at(-1);
    assert.ok(result?.type === 'return', '当前用例应已创建 HTTP 服务');
    return result.value;
  },
};
