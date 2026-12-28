/**
 * CR4（R4/p17-4）：`limits.http.maxConnections` 的内核端点口径。
 *
 * 旧实现：AG-UI / MCP 端点各自读 `runtimeLimits.defaults()`（**只读出厂值**）——同一份
 * limits 在 app 侧走 `resolve`（配置 > env > 默认值）、在内核端点走默认值，运维「降连接数
 * 防 fd 耗尽」时表现为部分生效。现在统一走 `RuntimeLimits.httpMaxConnections(配置)`。
 *
 * 判据两层：① 限额入口的优先级链；② 端点构造后 `server.maxConnections` 真的取到配置值。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { httpProbe } from '../fixtures/httpServerProbe.ts';
vi.mock('node:http', async () => (await import('../fixtures/httpServerProbe.ts')).httpProbe.module);

import { runtimeLimits } from '../../src/kernel/util/runtimeLimits.ts';
import { McpHttpServer } from '../../src/protocols/mcp/mcpHttpServer.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

/** 最小工具端口（端点构造只需要它能列举与执行）。 */
class StubToolPort implements ToolPort {
  public readonly name = 'stub';

  public list(): readonly [] {
    return [];
  }

  public async execute(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: '' };
  }
}

test('CR4/p17-4：httpMaxConnections 走「配置 > 环境变量 > 数据默认值」', () => {
  const defaults = runtimeLimits.defaults().http.maxConnections;
  assert.equal(runtimeLimits.httpMaxConnections(undefined, {}), defaults);
  assert.equal(
    runtimeLimits.httpMaxConnections(undefined, { ATTESTKERN_HTTP_MAX_CONNECTIONS: '64' }),
    64,
    '环境变量必须生效（旧实现读 defaults() 时对它完全无效）',
  );
  assert.equal(
    runtimeLimits.httpMaxConnections({ http: { maxConnections: 7 } }, { ATTESTKERN_HTTP_MAX_CONNECTIONS: '64' }),
    7,
    '显式配置压过环境变量',
  );
  assert.throws(
    () => runtimeLimits.httpMaxConnections({ http: { maxConnections: 0 } }, {}),
    /maxConnections/,
    '越界值必须点名报错（fail-closed，不静默回落）',
  );
});

test('CR4/p17-4：MCP 端点按传入的 limits 段设置 maxConnections', async () => {
  const server = new McpHttpServer(
    { tools: new StubToolPort(), context: { sessionId: 's-limits', workspaceRoot: process.cwd() } },
    { host: '127.0.0.1', port: 0, limits: { http: { maxConnections: 7 } } },
  testHost
  );
  assert.equal(httpProbe.server.maxConnections, 7);
  await server.close();

  const fromEnv = new McpHttpServer(
    { tools: new StubToolPort(), context: { sessionId: 's-limits', workspaceRoot: process.cwd() } },
    { host: '127.0.0.1', port: 0 },
  testHost
  );
  assert.equal(httpProbe.server.maxConnections, runtimeLimits.httpMaxConnections(undefined, {}));
  await fromEnv.close();
});
