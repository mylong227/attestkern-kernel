/**
 * 覆盖补测：`adapters/tool/web/webFetchTool.ts`（`web_fetch`）。
 *
 * 两条通道分开测：
 * 1. 注入通道（`fetchDocument` + `trustedTransport`）：参数钳制、渲染、失败映射、SSRF 拦截；
 * 2. 内置通道：`globalThis.fetch` 换成**脚本化假 Response**（注入 fetch，零 socket、零外网），
 *    覆盖 text/html/json/pdf、空响应体、按字节截断、302 重定向与超过 3 跳的 fail-closed；
 *    DNS 复核用 `node:dns/promises` 桩（不查真实 DNS）。
 *
 * 已知**不可达**：`fetchWithBuiltin` 的 `response === undefined` 兜底（循环至少执行一次）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { WebFetchTool } from '../../../../src/kernel/adapters/tool/web/webFetchTool.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const dnsState = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>();
  return {
    ...actual,
    lookup: (...args: unknown[]): unknown => dnsState.lookup(...args),
  };
});

const context: ToolContext = { sessionId: 'sess-web', workspaceRoot: process.cwd() };

const call = (url: string, extra: Record<string, unknown> = {}): ToolCall => ({
  id: 'call-web',
  name: 'web_fetch',
  arguments: { url, ...extra },
});

const limits = { webFetchMaxBytes: 111, webFetchTimeoutMs: 222 };

/** 内置通道的 SSRF 选项：放行本机回环（假 fetch 不真正连接），元数据仍拒。 */
const localSsrf = { allowPrivate: true, allowMetadata: false };

interface FakePart {
  readonly status?: number;
  readonly contentType?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** 正文分块；省略/null 表示无 body（204/302 这类响应）。 */
  readonly chunks?: readonly (string | Uint8Array)[] | null;
}

/** 造一个只实现 webFetch 用到的字段的 Response。 */
const responseOf = (part: FakePart): Response => {
  const chunks = part.chunks ?? null;
  const encoded = chunks === null ? null : chunks.map((chunk) => Buffer.from(chunk));
  let cursor = 0;
  const body =
    encoded === null
      ? null
      : {
          cancel: async (): Promise<void> => {
            cursor = encoded.length;
          },
          getReader: (): {
            read: () => Promise<{ readonly done: boolean; readonly value: Uint8Array | undefined }>;
            cancel: () => Promise<void>;
          } => ({
            read: async () =>
              cursor < encoded.length
                ? { done: false, value: new Uint8Array(encoded[cursor++]!) }
                : { done: true, value: undefined },
            cancel: async (): Promise<void> => {
              cursor = encoded.length;
            },
          }),
        };
  const headers = new Headers({
    ...(part.contentType === undefined ? {} : { 'content-type': part.contentType }),
    ...part.headers,
  });
  return { status: part.status ?? 200, headers, body } as unknown as Response;
};

/** 依次把给定的假响应喂给内置 `fetch`；多余调用直接失败（防测试漏算跳数）。 */
const withFetch = async <T>(
  parts: readonly FakePart[],
  task: () => Promise<T>,
): Promise<T> => {
  let index = 0;
  vi.stubGlobal('fetch', async () => {
    const part = parts[index];
    index += 1;
    if (part === undefined) throw new Error('unexpected extra fetch');
    return responseOf(part);
  });
  try {
    return await task();
  } finally {
    vi.unstubAllGlobals();
  }
};

test('定义：url 必填；max_bytes / timeout_ms 说明里的 default 与 hard max 来自生效限额', () => {
  const tool = new WebFetchTool({ limits });
  assert.deepEqual(tool.definition.parameters.required, ['url']);
  const properties = tool.definition.parameters.properties as Record<
    string,
    { description?: string }
  >;
  assert.match(properties['max_bytes']?.description ?? '', /111/);
  assert.match(properties['max_bytes']?.description ?? '', /2000000/);
  assert.match(properties['timeout_ms']?.description ?? '', /222/);
  assert.match(properties['timeout_ms']?.description ?? '', /300000/);
  assert.equal(tool.definition.name, 'web_fetch');
});

test('URL 校验：非 http(s) / 非法 URL / 空串 ⇒ ok:false（不发起请求）', async () => {
  let fetched = 0;
  const tool = new WebFetchTool({
    trustedTransport: true,
    fetchDocument: async () => {
      fetched += 1;
      return { status: 200, contentType: 'text/plain', body: 'x', truncated: false };
    },
  });
  for (const url of ['file:///etc/passwd', 'ftp://example.com/x', 'not a url', '']) {
    const result = await tool.handle(call(url), context);
    assert.equal(result.ok, false, url);
    assert.match(String(result.error), /仅支持 http\/https URL/);
  }
  // url 参数完全缺失（undefined → 空串）同样落在这条 fail-closed 分支。
  const missing = await tool.handle({ id: 'c', name: 'web_fetch', arguments: {} }, context);
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /仅支持 http\/https URL/);
  assert.equal(fetched, 0);
});

test('两个抓取工具分别保留各自主机名单和严格策略，拒绝时不调用传输', async () => {
  const seen: string[] = [];
  const create = (env: NodeJS.ProcessEnv) => KernelEnv.withSnapshot(env, () => new WebFetchTool({
    trustedTransport: true, ssrf: localSsrf,
    fetchDocument: async url => {
      seen.push(url);
      return { status: 200, contentType: 'text/plain', body: 'ok', truncated: false };
    },
  }));
  const strict = create({ [ENV.ssrfStrict]: '1', [ENV.egressAllowPrivate]: '1' });
  const local = create({ [ENV.egressAllowHosts]: '127.0.0.1' });
  const url = 'http://127.0.0.1/';
  await KernelEnv.withSnapshot({}, async () => {
    assert.equal((await strict.handle(call(url), context)).ok, false);
    assert.equal((await local.handle(call('https://example.org/'), context)).ok, false);
  });
  await KernelEnv.withSnapshot({ [ENV.ssrfStrict]: '1' }, async () => {
    assert.equal((await local.handle(call(url), context)).ok, true);
  });
  assert.deepEqual(seen, [url]);
});

test('注入通道：参数钳制（默认回落 / 硬上限）透传给抓取实现', async () => {
  const seen: { url: string; maxBytes: number; timeoutMs: number }[] = [];
  const tool = new WebFetchTool({
    limits,
    trustedTransport: true,
    ssrf: localSsrf,
    fetchDocument: async (url, maxBytes, timeoutMs) => {
      seen.push({ url, maxBytes, timeoutMs });
      return { status: 200, contentType: 'text/plain', body: 'ok', truncated: false };
    },
  });
  await tool.handle(call('http://example.com/a', { max_bytes: 5, timeout_ms: 7.9 }), context);
  await tool.handle(call('http://example.com/b', { max_bytes: 'big', timeout_ms: 0 }), context);
  await tool.handle(call('http://example.com/c', { max_bytes: 99_999_999, timeout_ms: 999_999 }), context);
  assert.deepEqual(seen, [
    { url: 'http://example.com/a', maxBytes: 5, timeoutMs: 7 },
    { url: 'http://example.com/b', maxBytes: 111, timeoutMs: 222 },
    { url: 'http://example.com/c', maxBytes: 2_000_000, timeoutMs: 300_000 },
  ]);
});

test('注入通道：渲染状态行 + 正文；空正文 / 截断 / 未知类型都有明确文案', async () => {
  const tool = new WebFetchTool({
    trustedTransport: true,
    ssrf: localSsrf,
    fetchDocument: async () => ({
      status: 200,
      contentType: 'text/plain',
      body: 'hello',
      truncated: false,
    }),
  });
  const normal = await tool.handle(call('http://example.com/x'), context);
  assert.equal(normal.ok, true);
  assert.equal(
    normal.output,
    '[web_fetch] http://example.com/x → HTTP 200（text/plain，5 字符）\nhello',
  );

  const empty = new WebFetchTool({
    trustedTransport: true,
    ssrf: localSsrf,
    fetchDocument: async () => ({ status: 200, contentType: '', body: '', truncated: true }),
  });
  const emptyResult = await empty.handle(call('http://example.com/e'), context);
  assert.equal(
    emptyResult.output,
    '[web_fetch] http://example.com/e → HTTP 200（未知类型，0 字符，已按上限截断）\n（响应体为空）',
  );
});

test('注入通道：抓取实现抛错 ⇒ 抓取失败文案；自定义传输缺 trustedTransport ⇒ 拒绝', async () => {
  const failing = new WebFetchTool({
    trustedTransport: true,
    ssrf: localSsrf,
    fetchDocument: async () => {
      throw new Error('socket hang up');
    },
  });
  const failed = await failing.handle(call('http://example.com/x'), context);
  assert.equal(failed.ok, false);
  assert.match(String(failed.error), /抓取失败: socket hang up/);

  let invoked = 0;
  const untrusted = new WebFetchTool({
    fetchDocument: async () => {
      invoked += 1;
      return { status: 200, contentType: 'text/plain', body: 'ok', truncated: false };
    },
  });
  const rejected = await untrusted.handle(call('https://example.com/x'), context);
  assert.equal(rejected.ok, false);
  assert.match(String(rejected.error), /trustedTransport/);
  assert.equal(invoked, 0);
});

test('SSRF：注入策略命中的元数据主机被 egress 拦截（两条通道都在抓取前拒）', async () => {
  const blockedSsrf = {
    policy: { metadataHosts: ['blocked.example'], internalSuffixes: [], ipv4Blocks: [] },
  };
  const injected = new WebFetchTool({
    trustedTransport: true,
    ssrf: blockedSsrf,
    fetchDocument: async () => {
      throw new Error('不应走到抓取');
    },
  });
  const blocked = await injected.handle(call('http://blocked.example/x'), context);
  assert.equal(blocked.ok, false);
  assert.match(String(blocked.error), /egress 拦截/);

  const builtin = new WebFetchTool({ ssrf: blockedSsrf });
  const builtinBlocked = await builtin.handle(call('http://blocked.example/x'), context);
  assert.equal(builtinBlocked.ok, false);
  assert.match(String(builtinBlocked.error), /egress 拦截/);
});

test('内置通道：text/plain 原样返回', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [{ contentType: 'text/plain; charset=utf-8', chunks: ['hello world'] }],
    () => tool.handle(call('http://127.0.0.1/plain'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /HTTP 200（text\/plain; charset=utf-8，11 字符）/);
  assert.match(String(result.output), /\nhello world$/);
});

test('内置通道：text/html 转文本（不把标签原样塞回）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [
      {
        contentType: 'text/html',
        chunks: ['<html><body><article><p>Hello readable article</p></article></body></html>'],
      },
    ],
    () => tool.handle(call('http://127.0.0.1/html'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /Hello readable article/);
  assert.doesNotMatch(String(result.output), /<p>/);
});

test('内置通道：application/json 原样返回（不做转换）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [{ contentType: 'application/json', chunks: ['{"a":1}'] }],
    () => tool.handle(call('http://127.0.0.1/json'), context),
  );
  assert.match(String(result.output), /\n\{"a":1\}$/);
});

test('内置通道：PDF 文本提取为空时如实说明（不把空串当正文）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [{ contentType: 'application/pdf', chunks: ['not-a-real-pdf'] }],
    () => tool.handle(call('http://127.0.0.1/pdf'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /PDF 文本提取为空/);
});

test('内置通道：PDF 可提取文本时返回提取结果（不是空提示）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [
      {
        contentType: 'application/pdf',
        chunks: ['%PDF-1.4\n1 0 obj\nstream\nBT (Hello) Tj ET\nendstream\nendobj\n'],
      },
    ],
    () => tool.handle(call('http://127.0.0.1/pdf-text'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /\nHello$/);
  assert.doesNotMatch(String(result.output), /PDF 文本提取为空/);
});

test('内置通道：空响应体（204）⇒ 未知类型 + 空正文提示', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch([{ status: 204, chunks: null }], () =>
    tool.handle(call('http://127.0.0.1/empty'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /HTTP 204（未知类型，0 字符）/);
  assert.match(String(result.output), /（响应体为空）/);
});

test('内置通道：超过 max_bytes 边读边截断并标记', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [{ contentType: 'text/plain', chunks: ['x'.repeat(400)] }],
    () => tool.handle(call('http://127.0.0.1/big', { max_bytes: 50 }), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /50 字符，已按上限截断/);
  const body = String(result.output).split('\n')[1] ?? '';
  assert.equal(body.length, 50);
});

test('内置通道：302 跟随重定向（location 相对路径解析）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const result = await withFetch(
    [
      { status: 302, headers: { location: '/plain' }, chunks: [] },
      { contentType: 'text/plain', chunks: ['hello world'] },
    ],
    () => tool.handle(call('http://127.0.0.1/redirect'), context),
  );
  assert.equal(result.ok, true, result.error);
  assert.match(String(result.output), /\nhello world$/);
});

test('内置通道：重定向超过 3 跳 ⇒ fail-closed（不无限跟）', async () => {
  const tool = new WebFetchTool({ ssrf: localSsrf });
  const loop = { status: 302, headers: { location: '/loop' }, chunks: [] } as const;
  const result = await withFetch([loop, loop, loop, loop], () =>
    tool.handle(call('http://127.0.0.1/loop'), context),
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /重定向超过 3 跳/);
});

test('注入通道：URL 带用户名/密码也被 egress 拦截（防内嵌凭据）', async () => {
  const tool = new WebFetchTool({
    trustedTransport: true,
    fetchDocument: async () => {
      throw new Error('不应走到抓取');
    },
  });
  const result = await tool.handle(call('http://user:pass@example.com/x'), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /不得内嵌用户名\/密码/);
});

test('内置通道：DNS 解析到私有网段 ⇒ 异步复核拦截（不发起请求）', async () => {
  dnsState.lookup.mockResolvedValue([{ address: '10.0.0.1', family: 4 }]);
  try {
    const tool = new WebFetchTool({ ssrf: { allowPrivate: false, allowMetadata: false } });
    const result = await tool.handle(call('http://internal.example/x'), context);
    assert.equal(result.ok, false);
    assert.match(String(result.error), /egress 拦截: 私有\/保留 IPv4 被拦截: 10\.0\.0\.1/);
  } finally {
    dnsState.lookup.mockReset();
  }
});

test('内置通道：流块值为 undefined 时被跳过（不写入缓冲）', async () => {
  let reads = 0;
  const reader = {
    read: async (): Promise<{ readonly done: boolean; readonly value: Uint8Array | undefined }> => {
      reads += 1;
      return reads === 1
        ? { done: false, value: undefined }
        : { done: true, value: undefined };
    },
    cancel: async (): Promise<void> => undefined,
  };
  const fakeResponse = {
    status: 200,
    headers: new Headers({ 'content-type': 'text/plain' }),
    body: { getReader: () => reader },
  } as unknown as Response;
  vi.stubGlobal('fetch', async () => fakeResponse);
  try {
    const result = await new WebFetchTool({ ssrf: localSsrf }).handle(
      call('http://127.0.0.1/stream'),
      context,
    );
    assert.equal(result.ok, true, result.error);
    assert.match(String(result.output), /0 字符/);
    assert.match(String(result.output), /（响应体为空）/);
  } finally {
    vi.unstubAllGlobals();
  }
});
