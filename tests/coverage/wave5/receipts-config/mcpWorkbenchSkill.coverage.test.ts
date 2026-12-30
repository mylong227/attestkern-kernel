/**
 * 覆盖补测：`src/protocols/mcp/mcpHttpServer.ts`、`src/kernel/workbench/workbenchServer.ts`、
 * `src/kernel/skill/skillMdCodec.ts` 的剩余边缘。
 *
 * - MCP / 工作台都监听 `127.0.0.1:0`（内核分配端口），客户端 `fetch` 打本机，不出网；
 *   非法请求 URL 用**回环裸 socket** 复现绝对形式请求目标；
 * - 工作台补：CORS 三种模式、令牌来源、会话列举/授权过滤、SSE 续传、请求体上限、自定义端口；
 * - MCP 补：精确 origin 白名单、CTA 头合并的三种消息形态、裸 URL 错误；
 * - SKILL.md 补：YAML 分支的字段过滤，以及**可选 `yaml` 解析失败时的单行回退**全路径。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import net from 'node:net';
import { afterAll, test } from 'vitest';

import { McpHttpServer } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { WorkbenchServer } from '../../../../src/kernel/workbench/workbenchServer.ts';
import { WorkbenchHub } from '../../../../src/kernel/workbench/workbenchHub.ts';
import { MemoryStorage } from '../../../../src/index.ts';
import { SkillMdCodec } from '../../../../src/kernel/skill/skillMdCodec.ts';
import type { McpHttpServerOptions } from '../../../../src/protocols/mcp/mcpHttpServer.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AskAnswer } from '../../../../src/contracts/ports/runtime/userResponder/askAnswer.ts';

/** 裸 socket 发一条请求行（复现代理合法的绝对形式目标），返回响应文本。 */
const rawRequest = (port: number, requestLine: string): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`${requestLine}\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let text = '';
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8');
    });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });

const statusOf = (raw: string): number => Number(/^HTTP\/1\.1 (\d{3})/u.exec(raw)?.[1] ?? 0);

/** MCP 测试工具。 */
const tools: ToolPort = {
  name: 'probe-tools',
  list: () => [{ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
};

const mcpOptions = (): McpHttpServerOptions => ({
  tools,
  context: { sessionId: 'sess-mcp', workspaceRoot: '.' },
  serverInfo: { name: 'probe', version: '1.0.0' },
});

/** 会话事件。 */
const eventOf = (seq: number, content: string): SessionEvent => ({
  id: `e-${String(seq)}`,
  type: 'user',
  sessionId: 'sess-wb',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload: { content },
});

/** 读 SSE 直到谓词满足（有超时）。 */
const readSse = async (url: string, until: (text: string) => boolean): Promise<string> => {
  const response = await fetch(url, { headers: { accept: 'text/event-stream' } });
  assert.equal(response.status, 200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + 3_000;
  while (!until(text)) {
    if (Date.now() > deadline) throw new Error(`SSE 超时：${text.slice(0, 300)}`);
    const next = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 1_000),
      ),
    ]);
    if (next.done === true) break;
    text += decoder.decode(next.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return text;
};

test('McpHttpServer：精确 origin 白名单 + CTA 头的三种消息形态', async () => {
  const seen: unknown[] = [];
  const server = new McpHttpServer(
    {
      ...mcpOptions(),
      cta: {
        verify: (input) => {
          seen.push(input.attestation);
          return { ok: true };
        },
      },
    },
    { host: '127.0.0.1', port: 0, corsOrigin: 'http://ui.example' },
  testHost
  );
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  const headers = (extra: Record<string, string> = {}): Record<string, string> => ({
    'content-type': 'application/json',
    accept: 'application/json',
    ...extra,
  });
  try {
    const allowed = await fetch(`${base}/mcp`, { headers: { origin: 'http://ui.example' } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://ui.example');
    const denied = await fetch(`${base}/mcp`, { headers: { origin: 'http://other.example' } });
    assert.equal(denied.headers.get('access-control-allow-origin'), null);

    // 形态一：通知没有 params ⇒ 头原样跳过。
    const notification = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: headers({ 'mcp-ctx-isolation': '{"taintLatticeLevel":"TRUSTED_ONLY"}' }),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    assert.equal(notification.status, 202);

    // 形态二 a：头值是 JSON 数组 ⇒ 非对象，按非法头拒绝。
    const arrayHeader = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: headers({ 'mcp-ctx-isolation': '[1,2]' }),
      body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/list', params: {} }),
    });
    assert.equal(arrayHeader.status, 400, '数组不是合法 attestation');
    // 形态二 b：params 不是对象 ⇒ 原样跳过。
    const arrayParams = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: headers({ 'mcp-ctx-isolation': '{"taintLatticeLevel":"TRUSTED_ONLY"}' }),
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: [1, 2] }),
    });
    assert.equal(arrayParams.status, 400, '参数形状非法由信封校验拒绝');

    // 形态三：_meta 不是对象 ⇒ 重建 _meta 并写入 attestation。
    const oddMeta = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: headers({
        'mcp-method': 'tools/list',
        'mcp-protocol-version': McpProtocol.PROTOCOL_VERSION_V2,
        'mcp-ctx-isolation': '{"taintLatticeLevel":"MIXED_TAINT"}',
      }),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        params: {
          _meta: [],
          [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
          [McpProtocol.META_CLIENT_CAPABILITIES]: {},
        },
      }),
    });
    assert.equal(oddMeta.status, 400, '非对象 _meta 必须 fail-closed，不得被头合并重建绕过');
    assert.equal(seen.length, 0, 'tools/list 不触发 CTA 校验（校验在工具执行期）');
  } finally {
    await server.close();
  }
});

test('McpHttpServer：非法请求 URL ⇒ 400（不是进程崩溃）', async () => {
  const server = new McpHttpServer(mcpOptions(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  try {
    const raw = await rawRequest(address.port, 'GET http://[ HTTP/1.1');
    assert.equal(statusOf(raw), 400);
    assert.match(raw, /非法的请求 URL/u);
  } finally {
    await server.close();
  }
});

test('McpHttpServer：单条与批量响应选择、通知不产生响应', async () => {
  const server = new McpHttpServer(mcpOptions(), { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  try {
    const onlyNotifications = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]),
    });
    assert.equal(onlyNotifications.status, 202, '批量里全是通知 ⇒ 202 无响应体');
    const batch = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
      ]),
    });
    assert.equal(batch.status, 200);
    const replies = (await batch.json()) as { id: number }[];
    assert.deepEqual(replies.map((reply) => reply.id), [7]);
  } finally {
    await server.close();
  }
});

test('WorkbenchServer：CORS 三种模式、令牌来源与回环 origin 解析失败', async () => {
  const storage = new MemoryStorage();
  const exact = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0, token: 'tok' },
    corsOrigin: 'http://ui.example',
  });
  const exactAddress = await exact.listen();
  const exactBase = `http://127.0.0.1:${String(exactAddress.port)}`;
  try {
    assert.equal((await fetch(`${exactBase}/health`)).status, 200);
    assert.equal((await fetch(`${exactBase}/api/sessions`)).status, 401, '未授权必须 401');
    const allowed = await fetch(`${exactBase}/api/sessions`, {
      headers: { authorization: 'Bearer tok', origin: 'http://ui.example' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://ui.example');
    assert.equal(allowed.headers.get('vary'), 'origin');
    const denied = await fetch(`${exactBase}/api/sessions`, {
      headers: { authorization: 'Bearer tok', origin: 'http://other.example' },
    });
    assert.equal(denied.status, 401, 'Origin 防线与 CORS 同源');
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    const preflight = await fetch(`${exactBase}/api/sessions`, {
      method: 'OPTIONS',
      headers: { origin: 'http://ui.example', 'access-control-request-method': 'GET' },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /GET, POST, OPTIONS/u);
  } finally {
    await exact.close();
  }

  const wildcard = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: 0 },
    corsOrigin: '*',
  });
  const wildcardAddress = await wildcard.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${String(wildcardAddress.port)}/health`, {
      headers: { origin: 'http://any.example' },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
  } finally {
    await wildcard.close();
  }

  const loopback = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const loopbackAddress = await loopback.listen();
  try {
    const base = `http://127.0.0.1:${String(loopbackAddress.port)}`;
    const echo = await fetch(`${base}/health`, { headers: { origin: 'http://localhost:5173' } });
    assert.equal(echo.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const malformed = await fetch(`${base}/health`, { headers: { origin: 'not a url' } });
    assert.equal(malformed.headers.get('access-control-allow-origin'), null, '非法 origin 不解析即拒绝');
  } finally {
    await loopback.close();
  }
});

test('WorkbenchServer：会话列举（live ∪ discovered）与逐会话授权过滤', async () => {
  const storage = new MemoryStorage();
  const hub = new WorkbenchHub();
  hub.emit(eventOf(1, 'live-event'));
  const server = WorkbenchServer.create({
    storage,
    hub,
    http: { host: '127.0.0.1', port: 0 },
    discoverSessions: async () => ['sess-discovered', 'sess-wb', 'sess-denied'],
    authorizeSession: async (_request, sessionId, operation) =>
      !(sessionId === 'sess-denied' && operation === 'read'),
  });
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const listed = await fetch(`${base}/api/sessions`);
    assert.equal(listed.status, 200);
    const body = (await listed.json()) as {
      sessions: { sessionId: string; source: string; eventCount?: number }[];
    };
    assert.deepEqual(
      body.sessions.map((session) => session.sessionId).sort(),
      ['sess-discovered', 'sess-wb'],
      'discovered 去重、逐会话授权拒绝者不可见',
    );
    assert.equal(body.sessions.find((session) => session.sessionId === 'sess-wb')?.source, 'live');

    const forbidden = await fetch(`${base}/api/sessions/sess-denied`);
    assert.equal(forbidden.status, 403);
    const forbiddenEvents = await fetch(`${base}/api/sessions/sess-denied/events`, {
      headers: { accept: 'text/event-stream' },
    });
    assert.equal(forbiddenEvents.status, 403);
  } finally {
    await server.close();
  }
});

test('WorkbenchServer：SSE 续传（Last-Event-ID / ?from）与非法起点回退全量', async () => {
  const storage = new MemoryStorage();
  await storage.save('sess-resume', [eventOf(1, 'one'), eventOf(2, 'two')].map(event => ({
    ...event, sessionId: 'sess-resume',
  })));
  const hub = new WorkbenchHub();
  const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const fromQuery = await readSse(
      `${base}/api/sessions/sess-resume/events?from=2`,
      (text) => text.includes('event: user') && !text.includes('id: 3'),
    );
    assert.ok(!fromQuery.includes('id: 1\n') && !fromQuery.includes('id: 2\n'), '?from=2 跳过 ≤2');

    const withHeader = await fetch(`${base}/api/sessions/sess-resume/events`, {
      headers: { accept: 'text/event-stream', 'last-event-id': '2' },
    });
    assert.equal(withHeader.status, 200);
    await withHeader.body?.cancel().catch(() => undefined);

    const invalid = await readSse(
      `${base}/api/sessions/sess-resume/events?from=abc`,
      (text) => text.includes('id: 1'),
    );
    assert.match(invalid, /id: 1\n/u, '非法起点回退到全量回放');
    assert.match(invalid, /retry: 3000\n\n/u, '流首行提示浏览器重连间隔');
  } finally {
    await server.close();
  }
});

test('WorkbenchServer：请求体 413 / 坏 JSON 400 / 空体 400', async () => {
  const storage = new MemoryStorage();
  const server = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const tooLarge = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: { receipts: [] }, pad: 'x'.repeat(1_100_000) }),
    });
    assert.equal(tooLarge.status, 413);
    const badJson = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    assert.equal(badJson.status, 400);
    const empty = await fetch(`${base}/api/audit/verify`, { method: 'POST' });
    assert.equal(empty.status, 400, '空体解析为 {}，缺 pack.receipts 即 400');
    const emptyAnswer = await fetch(`${base}/api/sessions/sess-x/answers`, { method: 'POST' });
    assert.equal(emptyAnswer.status, 400);
  } finally {
    await server.close();
  }
});

test('WorkbenchServer：监听生命周期（未监听 close、port()、指定端口、非回环无授权）', async () => {
  const storage = new MemoryStorage();
  const unlistened = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  assert.equal(unlistened.port(), undefined);
  await unlistened.close();
  await unlistened.close();
  assert.equal(unlistened.port(), undefined);

  const first = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await first.listen();
  await first.close();
  const pinned = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: address.port },
  });
  try {
    const bound = await pinned.listen();
    assert.equal(bound.port, address.port, '显式端口必须生效（不再硬编码 0）');
    assert.equal(pinned.port(), address.port);
    assert.equal(bound.url.endsWith('/health'), true);
  } finally {
    await pinned.close();
  }

  const exposed = WorkbenchServer.create({
    storage,
    http: { host: '0.0.0.0', port: 0, token: 't' },
  });
  await assert.rejects(() => exposed.listen(), /非回环工作台需要配置 authorizeSession/u);
  await exposed.close();
});

test('WorkbenchServer 与 McpHttpServer：端口占用给出可行动失败', async () => {
  const storage = new MemoryStorage();
  const first = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
  const address = await first.listen();
  const second = WorkbenchServer.create({
    storage,
    http: { host: '127.0.0.1', port: address.port },
  });
  try {
    await assert.rejects(() => second.listen(), (error: unknown) => error instanceof Error);
  } finally {
    await first.close();
    await second.close();
  }

  const mcpFirst = new McpHttpServer(mcpOptions(), { host: '127.0.0.1', port: 0 }, testHost);
  const mcpAddress = await mcpFirst.listen();
  const mcpSecond = new McpHttpServer(mcpOptions(), {
    host: '127.0.0.1',
    port: mcpAddress.port,
  }, testHost);
  try {
    await assert.rejects(() => mcpSecond.listen(), /监听失败/u);
  } finally {
    await mcpFirst.close();
    await mcpSecond.close();
  }
});

test('WorkbenchServer：回答绑定（合法答案 / 无挂起 409）与审计复核', async () => {
  const storage = new MemoryStorage();
  const hub = new WorkbenchHub();
  const server = WorkbenchServer.create({ storage, hub, http: { host: '127.0.0.1', port: 0 } });
  const address = await server.listen();
  const base = `http://127.0.0.1:${String(address.port)}`;
  try {
    const pending = hub.ask([{ id: 'q1', question: '继续？' }], { sessionId: 'sess-wb' });
    const answered = await fetch(`${base}/api/sessions/sess-wb/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [{ id: 'q1', selected: ['是'] }] satisfies AskAnswer[] }),
    });
    assert.equal(answered.status, 200);
    assert.deepEqual(await pending, [{ id: 'q1', selected: ['是'] }]);
    const none = await fetch(`${base}/api/sessions/sess-wb/answers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: [] }),
    });
    assert.equal(none.status, 409);
    const audit = await fetch(`${base}/api/audit/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pack: { receipts: [] } }),
    });
    assert.equal(audit.status, 200);
    assert.equal(typeof ((await audit.json()) as { ok: boolean }).ok, 'boolean');
  } finally {
    await server.close();
  }
});

test('SkillMdCodec：YAML 分支的 tags 过滤与字段类型守卫', () => {
  const skill = SkillMdCodec.parse(
    [
      '---',
      'name: filtered',
      'description: 过滤',
      'tags: [a, a, "b", "", 3]',
      'resources: web',
      'license: 42',
      'exclusive: "true"',
      'metadata:',
      '  owner: platform',
      '  nested: { a: 1 }',
      'allowed-tools:',
      '  - read_file',
      '  - read_file',
      '---',
      '正文',
    ].join('\n'),
    'fallback',
    'bundled',
  );
  assert.deepEqual(skill.tags, ['a', 'b'], '数组去重、去空、非字符串被丢弃');
  assert.deepEqual(skill.resources, ['web'], '字符串形态走单行 tags 解析');
  assert.equal(skill.license, undefined, '非字符串 license 视为未设置');
  assert.equal(skill.exclusive, undefined, '仅布尔 true 才算独占');
  assert.deepEqual(skill.metadata, { owner: 'platform' }, 'metadata 只保留字符串值');
  assert.deepEqual(skill.allowedTools, ['read_file']);
  assert.equal(skill.trust, 'bundled');
});

test('SkillMdCodec：YAML 分支缺字段时回退到单行解析', () => {
  // name 缺失 → fromMatter 返回 undefined → 回退单行解析（fallbackName 补名）。
  const fallbackName = SkillMdCodec.parse(
    '---\ndescription: 只有描述\n---\n正文',
    'dir-skill',
  );
  assert.equal(fallbackName.name, 'dir-skill');
  assert.equal(fallbackName.description, '只有描述');

  // 正文为空 → 同样回退，随后因 instructions 为空 fail-closed。
  assert.throws(
    () => SkillMdCodec.parse('---\nname: a\ndescription: b\n---\n   ', 'x'),
    /name\/description 与正文/u,
  );
});

test('SkillMdCodec：YAML 解析失败 ⇒ 单行回退（tags/resources/optional/metadata 全走文本口径）', () => {
  const skill = SkillMdCodec.parse(
    [
      '---',
      'name: first',
      'description: 回退口径',
      'name: second',
      'tags: [x, "y", x]',
      'resources: [browser]',
      'exclusive: true',
      'license: MIT',
      'compatibility: "codex >= 1"',
      'allowed-tools: [read_file, shell]',
      'metadata: {"owner":"platform","tier":"1"}',
      '---',
      '正文',
    ].join('\n'),
  );
  assert.equal(skill.name, 'second', '重复 key 让 yaml 抛错，回退按行覆盖');
  assert.deepEqual(skill.tags, ['x', 'y']);
  assert.deepEqual(skill.resources, ['browser']);
  assert.equal(skill.exclusive, true);
  assert.equal(skill.license, 'MIT');
  // 回退口径不做引号剥离（文本字段原样保留）——如实钉住当前行为。
  assert.equal(skill.compatibility, '"codex >= 1"');
  assert.deepEqual(skill.allowedTools, ['read_file', 'shell']);
  assert.deepEqual(skill.metadata, { owner: 'platform', tier: '1' });
});

test('SkillMdCodec：回退路径的语法错误与 metadata 非对象/坏 JSON', () => {
  // 无法解析的行（无冒号）⇒ 明确报错，不静默跳过。
  assert.throws(
    () => SkillMdCodec.parse('---\nname: a\ndescription: d\nbroken-line\n---\n正文'),
    /frontmatter 无法解析/u,
  );
  // metadata 非 JSON 对象 ⇒ 视为未设置（不阻断解析）。
  const badMetadata = SkillMdCodec.parse(
    '---\nname: a\ndescription: d\nname: b\nmetadata: not-json\n---\n正文',
  );
  assert.equal(badMetadata.metadata, undefined);
  const arrayMetadata = SkillMdCodec.parse(
    '---\nname: a\ndescription: d\nname: b\nmetadata: [1,2]\n---\n正文',
  );
  assert.equal(arrayMetadata.metadata, undefined);
  const emptyMetadata = SkillMdCodec.parse(
    '---\nname: a\ndescription: d\nname: b\nmetadata: {"n": 1}\n---\n正文',
  );
  assert.equal(emptyMetadata.metadata, undefined, '无字符串值 ⇒ undefined');
});

test('SkillMdCodec：frontmatter 结构错误与 BOM', () => {
  assert.throws(() => SkillMdCodec.parse('no-frontmatter'), /缺少 frontmatter/u);
  assert.throws(() => SkillMdCodec.parse('---\nname: a\ndescription: b\n正文'), /未闭合/u);
  const bom = SkillMdCodec.parse('\uFEFF---\nname: bom\ndescription: 带 BOM\n---\n正文');
  assert.equal(bom.name, 'bom');
});

test('SkillMdCodec.serialize：可选字段齐全 / 缺省 / 空 metadata 不输出', () => {
  const full = SkillMdCodec.serialize({
    name: 'full',
    description: '全字段',
    instructions: '  正文  ',
    tags: ['a'],
    resources: ['browser'],
    exclusive: true,
    license: 'MIT',
    compatibility: 'codex >= 1',
    metadata: { owner: 'platform' },
    allowedTools: ['read_file'],
    trust: 'workspace',
  });
  assert.match(full, /tags: \[a\]/u);
  assert.match(full, /resources: \[browser\]/u);
  assert.match(full, /exclusive: true/u);
  assert.match(full, /license: MIT/u);
  assert.match(full, /compatibility: "codex >= 1"/u);
  assert.match(full, /metadata: \{"owner":"platform"\}/u);
  assert.match(full, /allowed-tools: \[read_file\]/u);
  const round = SkillMdCodec.parse(full);
  assert.deepEqual(round.metadata, { owner: 'platform' });
  assert.deepEqual(round.allowedTools, ['read_file']);

  const minimal = SkillMdCodec.serialize({
    name: 'minimal',
    description: '最少',
    instructions: '正文',
    trust: 'workspace',
    metadata: {},
    tags: [],
    resources: [],
    allowedTools: [],
  });
  assert.equal(minimal.includes('tags:'), false);
  assert.equal(minimal.includes('metadata:'), false);
  assert.equal(minimal.includes('allowed-tools:'), false);
});

test('SkillMdCodec：trust 缺省为 workspace', () => {
  const skill = SkillMdCodec.parse('---\nname: a\ndescription: b\n---\n正文');
  assert.equal(skill.trust, 'workspace');
});

/** 确保 net 在 afterAll 清理前不被 tree-shake（监听器已全部关闭）。 */
afterAll(() => {
  assert.ok(net.isIP('127.0.0.1') === 4);
});

