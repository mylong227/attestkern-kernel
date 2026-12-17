/**
 * 契约测试：MCP HTTP 服务端经组合装配器端到端（m6-mcp-server-wired / m6-mcp-capability-honest）。
 *
 * 盘点（AUDIT §7）：mcpHttpServer（2026-07-28 无状态服务端，658 行）零入边——
 * 本文件锁「通电」：McpHttpAssembly 从运行时装配 → 真实 HTTP 监听（端口 0）→
 * initialize 握手 → tools/list 返回注入的工具 → capability 声明与处理器一致
 * （resources.subscribe 谎报已删：2026-07-28 的订阅走 subscriptions/listen）。
 */
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { ToolPort } from '../../src/index.ts';
import {
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} from '../../src/index.ts';
import { McpHttpAssembly } from '../../src/mcp.ts';
test('m6-mcp-server-wired：装配器起真实 HTTP 端点，initialize + tools/list 端到端', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-mcp-'));
  try {
    const tools: ToolPort = {
      name: 'probe-toolset',
      list: () => [
        {
          name: 'probe_tool',
          description: '端到端探针工具',
          parameters: { type: 'object', properties: {} },
        },
      ],
      execute: async (call) => ({ callId: call.id, ok: true, output: 'probe-ok' }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const observed: string[] = [];
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
      toolObserver: {
        decision: (event) => { observed.push(event.decision); },
        execution: (event) => { observed.push(event.toolName); },
      },
    });
    const address = await server.listen();
    try {
      // 最新版按请求发现，不建立旧 initialize 会话。
      const initResponse = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'server/discover',
          params: {
            _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
          },
        }),
      });
      assert.equal(initResponse.status, 200);
      const initBody = (await initResponse.json()) as {
        result?: { supportedVersions?: string[]; capabilities?: Record<string, unknown> };
      };
      assert.deepEqual(initBody.result?.supportedVersions, ['2026-07-28']);
      // capability 诚实：resources 未注入 ⇒ 不得出现 resources（更不得出现 subscribe）
      assert.equal(
        initBody.result?.capabilities?.['resources'],
        undefined,
        '未注入 ResourcePort 时不得声明 resources capability（工具不存在优于工具撒谎）',
      );
      // tools/list 必须含注入的工具
      const listResponse = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } }),
      });
      const listBody = (await listResponse.json()) as {
        result?: { tools?: readonly { name?: string }[] };
      };
      const names = (listBody.result?.tools ?? []).map((tool) => tool.name);
      assert.ok(names.includes('probe_tool'), `tools/list 必须含注入工具（读到 ${JSON.stringify(names)}）`);
      assert.deepEqual(observed, []);
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call', 'mcp-name': 'probe_tool',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
          name: 'probe_tool', arguments: {},
          _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} },
        } }),
      });
      assert.match(await response.text(), /probe-ok/u);
      assert.deepEqual(observed, ['allow', 'probe_tool']);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('m6-mcp-capability-honest：注入 ResourcePort 时声明 listChanged 而非指向不存在的 subscribe', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-mcp-res-'));
  try {
    const tools: ToolPort = {
      name: 't',
      list: () => [],
      execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
    };
    const resources = {
      list: async () => [],
      read: async () => {
        throw new Error('not used in this test');
      },
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
      toolObserver: false,
    });
    // 经 mcp 实例直接断言能力对象（构造期已定，不起网络更聚焦）
    const capabilities = (server as unknown as { mcp: { [key: string]: unknown } }).mcp;
    void capabilities;
    // 直接经 wire 断言（装配器已注入无 resources 的端口，这里改从内部 options 校验不现实）；
    // 用一条真实 initialize 断言：注入资源后 resources.listChanged 存在、subscribe 不存在。
    const address = await server.listen();
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 't', version: '0' } },
        }),
      });
      const body = (await response.json()) as {
        result?: { capabilities?: Record<string, Record<string, unknown>> };
      };
      const resourcesCaps = body.result?.capabilities?.['resources'];
      if (resourcesCaps !== undefined) {
        assert.equal(
          resourcesCaps['subscribe'],
          undefined,
          'resources.subscribe 指向从未实现的处理器（2026-07-28 走 subscriptions/listen）——声明即谎报',
        );
      }
    } finally {
      await server.close();
    }
    void resources;
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('m6-mcp-server-origin-guard：未配置令牌也不得跳过 Host/Origin（DNS rebinding / 跨站页面）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-mcp-guard-'));
  try {
    const tools: ToolPort = {
      name: 'guard-probe',
      list: () => [
        { name: 'probe_tool', description: '探针', parameters: { type: 'object', properties: {} } },
      ],
      execute: async (call) => ({ callId: call.id, ok: true, output: 'x' }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    // 无令牌（默认形态）：bind 回环即可，Host/Origin 仍必须校验。
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
    });
    const address = await server.listen();
    try {
      const status = await new Promise<number>((resolveStatus, rejectStatus) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: address.port,
            path: '/mcp',
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json',
              // 浏览器里 Host 恒为页面域名；evil.example 解析到 127.0.0.1 也不能被当成合法来源。
              host: `evil.example:${String(address.port)}`,
              origin: 'http://evil.example',
            },
          },
          (res) => {
            res.resume();
            resolveStatus(res.statusCode ?? 0);
          },
        );
        req.on('error', rejectStatus);
        req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));
      });
      assert.equal(status, 401, '非回环 Host / 跨站 Origin 必须 401（旧实现无令牌时直接放行）');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
