/**
 * 硬化收口判据：毛边打磨（M9 polish）。
 *
 * 每条用例对应一个**已复现**的毛边缺陷（2026-11-06 审计），修复后在此钉死：
 *  - RC-1  回执链并发（异步 signer）分叉；
 *  - WB-1  非法 request-target 让工作台进程崩溃（未处理拒绝）；
 *  - WB-2  工作台忽略配置端口；
 *  - WB-3  SSE 回放期重复投递；
 *  - WB-4  /answers 接受错位/非法回答；
 *  - WB-5  非法输入 500（应为 400）与复核器畸形包；
 *  - WB-6  close() 非幂等；
 *  - ST-1  MemoryStorage.append 桶缺失时静默丢事件；
 *  - JCS-1 孤立代理项产出非法 UTF-8 / 非 JSON 对象被静默变成 {}；
 *  - MCP-3 CORS 预检被鉴权拦截、显式 corsOrigin 不生效；
 *  - MCP-1 fallback 路径静默丢门禁；
 *  - MCP-2 装配器用新建 ToolGate 替代 runtime.gate（绕过计划态/RBAC）。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AutoApproval,
  ConfigFactory,
  JsonlStorage,
  MemoryStorage,
  MockModel,
  PassthroughSandbox,
  ReceiptChain,
  Runtime,
  SilentEventPort,
  AuditPacks,
  type StoragePort,
  type ToolCall,
  type ToolPort,
  type ToolResult,
} from '../../src/index.ts';
import {
  Jcs,
  JcsError,
  type AuditPack,
  type AuditPackExpectation,
} from '../../src/receipts.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { McpHttpAssembly, McpProtocol, McpServeRunner, type McpServeOptions } from '../../src/mcp.ts';
import { WorkbenchServer } from '../../src/workbench.ts';
const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

let eventSeq = 0;
const eventOf = (
  type: 'user' | 'assistant',
  content: string,
  sessionId = 's',
): {
  id: string;
  type: 'user' | 'assistant';
  sessionId: string;
  timestamp: string;
  seq: number;
  payload: { content: string };
} => {
  eventSeq += 1;
  return {
    id: `ev-${String(eventSeq)}`,
    type,
    sessionId,
    timestamp: `2026-11-06T00:00:${String(eventSeq % 60).padStart(2, '0')}Z`,
    seq: eventSeq,
    payload: { content },
  };
}

const probeTools = (): ToolPort => {
  return {
    name: 'polish-probe',
    list: () => [
      {
        name: 'probe_tool',
        description: '探针工具',
        parameters: { type: 'object', properties: {} },
      },
    ],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
  };
}

/** 取一个空闲端口（先监听再关闭；测试内单次使用，无并发冲突）。 */
const freePort = async (): Promise<number> => {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

/** 发一段原始 HTTP 文本并读到连接关闭（用于非法 request-target）。 */
const rawHttp = (port: number, text: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const socket = netConnect({ host: '127.0.0.1', port }, () => socket.write(text));
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    socket.setTimeout(2_000, () => {
      socket.destroy();
      resolve(data);
    });
  });
}

test('m9-polish-receipt-chain-concurrency：异步 signer 下 8 并发 append 仍是单条线性链', async () => {
  const chain = new ReceiptChain({
    issuerId: 'issuer-polish',
    signer: {
      kid: 'kid-1',
      alg: 'EdDSA',
      sign: async () => {
        await delay(5);
        return new Uint8Array(64);
      },
    },
  });
  const receipts = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      chain.append({
        sessionId: 's',
        action: {
          kind: 'model_call',
          model: 'mock',
          promptDigest: String(index).padStart(64, '0'),
          ok: true,
        },
      }),
    ),
  );
  assert.deepEqual(
    receipts.map((receipt) => receipt.payload.seq),
    [1, 2, 3, 4, 5, 6, 7, 8],
    '并发 append 的 seq 必须唯一且连续',
  );
  const verdict = AuditPacks.verify({
    issuerId: 'issuer-polish',
    exportedAt: '2026-11-06T00:00:00.000Z',
    receipts,
  });
  assert.equal(verdict.ok, true, `链不得分叉：${JSON.stringify(verdict.problems)}`);
  assert.ok(!verdict.problems.some((p) => p.code === 'CHAIN_BREAK' || p.code === 'SEQ_GAP'));
});

test('m9-polish-workbench-malformed-url：非法 request-target 回 400，进程不崩', async () => {
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  const address = await server.listen();
  try {
    const raw = await rawHttp(
      address.port,
      'GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n',
    );
    assert.match(raw, /^HTTP\/1\.1 400/, `应回 400，实际：${raw.split('\r\n')[0] ?? ''}`);
    const health = await fetch(`http://127.0.0.1:${String(address.port)}/health`);
    assert.equal(health.status, 200, '坏请求之后服务必须仍存活');
  } finally {
    await server.close();
  }
});

test('m9-polish-workbench-port：listen() 使用配置端口（port 0 才由内核分配）', async () => {
  const port = await freePort();
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port },
  });
  const address = await server.listen();
  try {
    assert.equal(address.port, port, '配置端口必须被尊重');
  } finally {
    await server.close();
  }
});

test('m9-polish-workbench-sse-dedupe：回放期间到达的直播事件只投递一次', async () => {
  const e1 = eventOf('user', '历史');
  const e2 = eventOf('assistant', '回放期到达');
  let releaseLoad: (() => void) | undefined;
  const loadGate = new Promise<void>((resolve) => {
    releaseLoad = resolve;
  });
  const storage: StoragePort = {
    name: 'slow-memory',
    async save() {
      return undefined;
    },
    async load() {
      await loadGate;
      return [e1];
    },
  };
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  try {
    const response = await fetch(
      `http://127.0.0.1:${String(address.port)}/api/sessions/s/events`,
      { headers: { accept: 'text/event-stream' } },
    );
    assert.equal(response.status, 200);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    await delay(30);
    server.hub.emit(e2); // 订阅已建立、回放被 storage.load 卡住
    releaseLoad?.();
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 2_000;
    while ((text.match(/^id:/gm) ?? []).length < 2 && Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    void reader.cancel().catch(() => undefined);
    const e2Frames = (text.match(new RegExp(`"id":"${e2.id}"`, 'g')) ?? []).length;
    assert.equal(e2Frames, 1, `SSE 不得重复投递同一事件（收到 ${String(e2Frames)} 次）`);
    const e1Frames = (text.match(new RegExp(`"id":"${e1.id}"`, 'g')) ?? []).length;
    assert.equal(e1Frames, 1);
  } finally {
    await server.close();
  }
});

test('m9-polish-workbench-answers：错位/非法回答 409/400，正确回答才 resolve', async () => {
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  const address = await server.listen();
  try {
    const pending = server.hub.ask([{ id: 'q1', question: '继续？' }], { sessionId: 's' });
    const url = `http://127.0.0.1:${String(address.port)}/api/sessions/s/answers`;
    const wrong = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'WRONG', selected: ['x'] }] }),
    });
    assert.equal(wrong.status, 409, '错位回答必须 409（文档承诺）');
    const bad = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [null] }),
    });
    assert.equal(bad.status, 400, '非法回答形状必须 400');
    const ok = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: ['是'] }] }),
    });
    assert.equal(ok.status, 200);
    assert.deepEqual(await pending, [{ id: 'q1', selected: ['是'] }]);
  } finally {
    await server.close();
  }
});

test('m9-polish-workbench-bad-input-400：畸形会话 id / null body / 畸形审计包都回 400', async () => {
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  const address = await server.listen();
  try {
    const base = `http://127.0.0.1:${String(address.port)}`;
    const malformedId = await fetch(`${base}/api/sessions/%E0%A4%A/state`);
    assert.equal(malformedId.status, 400, '非法百分号编码应 400 而非 500');
    const nullBody = await fetch(`${base}/api/sessions/s/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'null',
    });
    assert.equal(nullBody.status, 400);
    const nullPack = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: null }),
    });
    assert.equal(nullPack.status, 400);
    const emptyPack = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: {} }),
    });
    assert.equal(emptyPack.status, 400);
  } finally {
    await server.close();
  }
});

test('m9-polish-verify-audit-pack-failclosd：公开复核器对畸形包 fail-closed（不抛裸异常）', () => {
  for (const bad of [null, {}, { receipts: 'no' }, { receipts: [null] }]) {
    const verdict = AuditPacks.verify(bad as unknown as AuditPack);
    assert.equal(verdict.ok, false);
    assert.equal(verdict.compliant, false);
    assert.ok(
      verdict.problems.some((problem) => problem.code === 'MALFORMED_PACK'),
      `畸形包必须报 MALFORMED_PACK：${JSON.stringify(verdict.problems)}`,
    );
  }
});

test('m9-polish-workbench-close-idempotent：close() 可重复/未监听时安全', async () => {
  const idle = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  await assert.doesNotReject(async () => { await idle.close(); }, '未 listen 时 close 必须是 no-op');
  const server = WorkbenchServer.create({
    storage: new MemoryStorage(),
    http: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  await assert.doesNotReject(
    async () => { await Promise.all([server.close(), server.close()]); },
    '并发 close 不得抛错',
  );
  await assert.doesNotReject(async () => { await server.close(); }, '重复 close 必须幂等');
});

test('m9-polish-memory-append-empty-bucket：桶缺失时 append(fromCount=0) 不丢事件', async () => {
  const storage = new MemoryStorage();
  const first = eventOf('user', 'a');
  const second = eventOf('assistant', 'b');
  await storage.append?.('fresh', [first, second], 0);
  assert.deepEqual(await storage.load('fresh'), [first, second]);
});

test('m9-polish-jcs-wellformed：孤立代理项按 JSON.stringify 转义，非纯对象 fail-closed', () => {
  assert.equal(Jcs.serialize('\ud800'), '"\\ud800"', '孤立代理项必须转义（否则 UTF-8 编码成替换字符）');
  assert.equal(Jcs.serialize('😀'), '"😀"', '合法代理对保持原样');
  assert.throws(() => Jcs.serialize(new Date()), JcsError, 'Date 不是纯 JSON 对象，必须拒绝而非静默 {}');
  assert.throws(() => Jcs.serialize(new Map()), JcsError);
});

test('m9-polish-mcp-preflight-and-cors：预检免鉴权；显式 corsOrigin 对带令牌请求生效', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-polish-mcp-'));
  try {
    const tools = probeTools();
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
      http: {
        host: '127.0.0.1',
        port: 0,
        token: 'tok',
        corsOrigin: 'https://app.example.com',
      },
      tools,
    });
    const address = await server.listen();
    try {
      const base = `http://127.0.0.1:${String(address.port)}/mcp`;
      const preflight = await fetch(base, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://app.example.com',
          'access-control-request-method': 'POST',
        },
      });
      assert.equal(preflight.status, 204, 'CORS 预检不得要求令牌');
      const initialize = await fetch(base, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: 'Bearer tok',
          origin: 'https://app.example.com',
          'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
          'mcp-method': 'tools/list',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: {
            _meta: {
              [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
              [McpProtocol.META_CLIENT_CAPABILITIES]: {},
            },
          },
        }),
      });
      assert.equal(initialize.status, 200, '显式 corsOrigin 必须同时通过 Origin 防线');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('m9-polish-mcp-fallback-gate：fallback 路径不会静默丢掉调用方的 gate', async () => {
  let captured: McpServeOptions | undefined;
  const gate = { gate: async (): Promise<ToolResult | undefined> => undefined };
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({
      available: true,
      supports20260728: false,
      protocolVersion: '2025-11-25',
      modules: [],
    }),
    createFallbackServer: (options) => {
      captured = options;
    },
    write: () => undefined,
  });
  void runner
    .run(
      {
        tools: probeTools(),
        context: { sessionId: 's', workspaceRoot: process.cwd() },
        gate,
      },
      () => undefined,
    )
    .catch(() => undefined);
  await delay(20);
  assert.ok(captured !== undefined, '应走 fallback 工厂');
  assert.equal(captured?.fallbackGate, gate, 'fallback 门禁应缺省取 gate（否则外部调用无审批/沙箱）');
});

test('m9-polish-audit-tail-binding：带外摘要（条数+尾哈希）可检出尾篡改/尾截断', async () => {
  const chain = new ReceiptChain({ issuerId: 'issue-tail', now: () => '2026-11-06T00:00:00.000Z' });
  const receipts = [];
  for (let index = 0; index < 3; index += 1) {
    receipts.push(
      await chain.append({
        sessionId: 's',
        action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
      }),
    );
  }
  const pack: AuditPack = {
    issuerId: 'issue-tail',
    exportedAt: '2026-11-06T00:00:00.000Z',
    receipts,
  };
  const last = receipts[2];
  assert.ok(last !== undefined);
  const expected: AuditPackExpectation = {
    receiptCount: 3,
    tailHash: ReceiptChain.hashOf(last.payload),
  };
  assert.equal(AuditPacks.verify(pack, undefined, expected).ok, true, '未改动时可信摘要应通过');

  const tamperedTail: AuditPack = {
    ...pack,
    receipts: [
      receipts[0]!,
      receipts[1]!,
      { ...last, payload: { ...last.payload, sessionId: 'evil' } },
    ],
  };
  const tampered = AuditPacks.verify(tamperedTail, undefined, expected);
  assert.equal(tampered.ok, false, '尾条被改必须被可信摘要检出（无摘要时链自洽是已知局限）');
  assert.ok(tampered.problems.some((problem) => problem.code === 'EXPECTED_MISMATCH'));

  const truncated = AuditPacks.verify({ ...pack, receipts: receipts.slice(0, 2) }, undefined, expected);
  assert.equal(truncated.ok, false, '删尾条必须被条数/尾哈希检出');
  assert.ok(truncated.problems.some((problem) => problem.code === 'EXPECTED_MISMATCH'));
});

test('m9-polish-session-id-codec：空串与 "_" 不再共用文件；超长 id 报可行动错误', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-polish-codec-'));
  try {
    const storage = new JsonlStorage(dir);
    const empty = eventOf('user', 'empty-id');
    const underscore = eventOf('assistant', 'underscore-id');
    await storage.save('', [empty]);
    await storage.save('_', [underscore]);
    assert.deepEqual(await storage.load(''), [empty], '空串 sessionId 不得读到 "_" 会话');
    assert.deepEqual(await storage.load('_'), [underscore]);
    await assert.rejects(
      () => storage.save('x'.repeat(300), [empty]),
      /sessionId 过长/,
      '超长 id 必须给可行动错误（旧实现抛裸 ENOENT）',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('m9-polish-mcp-assembly-uses-runtime-gate：装配器使用 runtime.gate（含计划态/RBAC）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-polish-mcp2-'));
  try {
    const tools = probeTools();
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
    const gate = runtime.gate as unknown as {
      gate: (call: ToolCall, sessionId: string) => Promise<ToolResult | undefined>;
    };
    const original = gate.gate.bind(runtime.gate);
    let calls = 0;
    gate.gate = async (call, sessionId) => {
      calls += 1;
      return original(call, sessionId);
    };
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
    });
    const address = await server.listen();
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call', 'mcp-name': 'probe_tool' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'probe_tool', arguments: {}, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
        }),
      });
      assert.equal(response.status, 200);
      assert.equal(calls, 1, '外部 MCP 调用必须经过 runtime.gate（不得另建无计划态的门禁）');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
