/**
 * 覆盖率补测（wave2 / protocols-derive）：`McpConnector` 真实 stdio 路径。
 *
 * 与 `wave2/browser-mcp` 的替身版互补：这里 spawn 本机 node 夹具
 * （`fixtures/fake-mcp-server.mjs`），走真实 spawn/管道/握手/关闭，不出网。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';

import { McpConnector } from '../../../../src/protocols/mcp/mcpConnector.ts';
import { McpClient } from '../../../../src/protocols/mcp/mcpClient.ts';
import { McpStatelessClient } from '../../../../src/protocols/mcp/mcpStatelessClient.ts';

const fixture = fileURLToPath(new URL('./fixtures/fake-mcp-server.mjs', import.meta.url));

const waitFor = async (predicate: () => boolean, label = 'condition'): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
};

/** 构造指向本机夹具的服务器配置。 */
const serverOf = (name: string, mode: string): { name: string; command: string; args: string[]; env: Record<string, string> } => ({
  name,
  command: process.execPath,
  args: [fixture],
  env: { FAKE_MCP_MODE: mode },
});

describe('McpConnector 真实 stdio', () => {
  test('白名单 / 远端 url / 缺 command 均在启动前拒绝', async () => {
    const connector = new McpConnector();
    const previous = process.env['OMNI_MCP_ALLOWLIST'];
    process.env['OMNI_MCP_ALLOWLIST'] = 'allowed';
    try {
      await assert.rejects(
        connector.connect({ name: 'blocked', command: process.execPath }),
        /白名单/u,
      );
    } finally {
      if (previous === undefined) delete process.env['OMNI_MCP_ALLOWLIST'];
      else process.env['OMNI_MCP_ALLOWLIST'] = previous;
    }
    await assert.rejects(
      connector.connect({ name: 'remote', url: 'http://127.0.0.1:1/mcp' }),
      /只支持本地 stdio/u,
    );
    await assert.rejects(connector.connect({ name: 'empty' }), /既无 command 也无 url/u);
  });

  test('auto：v2 discover 失败后回退 legacy，握手成功且工具可见', async () => {
    const connector = new McpConnector();
    const connection = await connector.connect(serverOf('fake-legacy', 'legacy'), 5_000);
    try {
      assert.ok(connection.client instanceof McpClient);
      assert.equal(connection.info.serverInfo.name, 'fake-legacy');
      const tools = await connection.client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name), ['echo']);
      const called = await connection.client.callTool('echo', { text: 'hi' });
      assert.equal(called.isError, false);
    } finally {
      connection.close();
    }
  });

  test('显式 v2：discover 成功走 McpStatelessClient', async () => {
    const previous = process.env['OMNI_MCP_PROTOCOL'];
    process.env['OMNI_MCP_PROTOCOL'] = '2026-07-28';
    try {
      const connection = await new McpConnector().connect(serverOf('fake-v2', 'v2'), 5_000);
      try {
        assert.ok(connection.client instanceof McpStatelessClient);
        assert.equal(connection.info.serverInfo.name, 'fake-v2');
      } finally {
        connection.close();
      }
    } finally {
      if (previous === undefined) delete process.env['OMNI_MCP_PROTOCOL'];
      else process.env['OMNI_MCP_PROTOCOL'] = previous;
    }
  });

  test('显式 legacy：不探测 v2，initialize 拒绝时整体失败', async () => {
    const previous = process.env['OMNI_MCP_PROTOCOL'];
    process.env['OMNI_MCP_PROTOCOL'] = 'legacy';
    try {
      await assert.rejects(
        new McpConnector().connect(serverOf('fake-reject', 'reject-init'), 5_000),
        /MCP 错误/u,
      );
    } finally {
      if (previous === undefined) delete process.env['OMNI_MCP_PROTOCOL'];
      else process.env['OMNI_MCP_PROTOCOL'] = previous;
    }
  });

  test('静默服务器：请求超时后关闭子进程并拒绝', async () => {
    const started = Date.now();
    await assert.rejects(
      new McpConnector().connect(serverOf('fake-silent', 'silent'), 60),
      /超时/u,
    );
    assert.ok(Date.now() - started < 5_000);
  });

  test('子进程启动即退出 / 命令不存在：握手失败并拒绝', async () => {
    await assert.rejects(
      new McpConnector().connect(serverOf('fake-exit', 'exit-immediately'), 5_000),
      /进程退出/u,
    );
    await assert.rejects(
      new McpConnector().connect(
        { name: 'missing', command: 'omni-definitely-missing-binary' },
        5_000,
      ),
      /ENOENT|spawn|not found/iu,
    );
  });

  test('onExit：子进程在握手后退出时通知监听者', async () => {
    const connection = await new McpConnector().connect(serverOf('fake-watch', 'exit-after-init'), 5_000);
    const seen: string[] = [];
    connection.onExit?.(() => {
      seen.push('exit');
    });
    try {
      await waitFor(() => seen.length === 1, 'onExit 回调');
    } finally {
      connection.close();
    }
  });
});
