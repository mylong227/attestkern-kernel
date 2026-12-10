/**
 * 本机 MCP stdio 服务器夹具（测试专用，不出网）。
 *
 * 按 `FAKE_MCP_MODE` 切换行为：legacy 握手 / v2 discover / 静默不响应 / 初始化后退出 /
 * 启动即退出 / 拒绝 initialize。全部输出为换行分隔 JSON-RPC。
 */
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_MCP_MODE ?? 'legacy';
const emit = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const reply = (id, result) => {
  emit({ jsonrpc: '2.0', id, result });
};
const fail = (id, code, message) => {
  emit({ jsonrpc: '2.0', id, error: { code, message } });
};
const serverInfo = { name: mode === 'v2' ? 'fake-v2' : 'fake-legacy', version: '1.0.0' };

const handle = (message) => {
  if (mode === 'silent') return;
  if (mode === 'exit-on-request') {
    process.exit(3);
    return;
  }
  if (message.method === 'server/discover') {
    if (mode === 'v2' || mode === 'exit-after-discover') {
      reply(message.id, {
        protocolVersion: '2026-07-28',
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
        serverInfo,
      });
      if (mode === 'exit-after-discover') setTimeout(() => process.exit(0), 40);
    } else {
      fail(message.id, -32601, 'discover unsupported');
    }
    return;
  }
  if (message.method === 'initialize') {
    if (mode === 'reject-init') {
      fail(message.id, -32603, 'init rejected');
      return;
    }
    reply(message.id, {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo,
    });
    if (mode === 'exit-after-init') {
      setTimeout(() => process.exit(0), 40);
    }
    return;
  }
  if (message.method === 'tools/list') {
    reply(message.id, {
      tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }],
    });
    return;
  }
  if (message.method === 'tools/call') {
    reply(message.id, { content: [{ type: 'text', text: 'ok' }], isError: false });
    return;
  }
  if (message.method === 'ping') {
    reply(message.id, {});
    return;
  }
  fail(message.id, -32601, `unknown ${String(message.method)}`);
};

const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
reader.on('line', (line) => {
  try {
    handle(JSON.parse(line));
  } catch {
    // 坏帧忽略：夹具只负责可预期请求。
  }
});
if (mode === 'exit-immediately') {
  process.exit(2);
}
