// M23 ssrfPolicy 接线判据——断线清偿：策略表从「声明/校验/透传三层齐全但运行时不喂」
// 修为「组合根解析 → seed → web_fetch 出站校验」全链。
// 覆盖：resolveSsrfPolicy 语义（缺省回落 / 归一化 / fail-closed）、WebFetchTool 注入策略后
// 自定义元数据主机被拦、未注入时行为不变（env 判定 + 默认档）、注入后正常域名照常抓取。
import { test } from 'vitest';
import assert from 'node:assert/strict';

import { SsrfPolicy, DEFAULT_SSRF_POLICY } from '../../src/kernel/security/ssrfPolicy.ts';
import { WebFetchTool } from '../../src/kernel/adapters/tool/web/webFetchTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

const call = (url: string): ToolCall => ({
  id: 'c1',
  name: 'web_fetch',
  arguments: { url },
});

test('resolveSsrfPolicy：undefined 回落默认档；自定义表归一化；非法条目 fail-closed 抛错', () => {
  assert.equal(SsrfPolicy.resolveSsrfPolicy(undefined), DEFAULT_SSRF_POLICY);
  const resolved = SsrfPolicy.resolveSsrfPolicy({ metadataHosts: ['Evil.Example'] });
  assert.deepEqual(resolved.metadataHosts, ['evil.example']);
  assert.throws(() => SsrfPolicy.resolveSsrfPolicy({ metadataHosts: [' '] }), /含非法主机/);
});

test('WebFetchTool：注入策略后自定义元数据主机被 egress 拦截（此前静默放行）', async () => {
  const tool = new WebFetchTool({
    trustedTransport: true,
    ssrf: { policy: { metadataHosts: ['blocked.example'], internalSuffixes: [], ipv4Blocks: [] } },
    fetchDocument: async () => {
      throw new Error('不应走到抓取——egress 必须先拦');
    },
  });
  const result = await tool.handle(call('http://blocked.example/x'), {} as never);
  assert.equal(result.ok, false);
  assert.ok(String(result.error).includes('egress 拦截'));
});

test('WebFetchTool：未注入 ssrf 时行为不变（默认档不认识自定义主机，可抓取）', async () => {
  let fetched = false;
  const tool = new WebFetchTool({
    trustedTransport: true,
    fetchDocument: async (url) => {
      fetched = true;
      return { url, status: 200, contentType: 'text/plain', body: 'ok', truncated: false };
    },
  });
  const result = await tool.handle(call('http://blocked.example/x'), {} as never);
  assert.equal(result.ok, true);
  assert.equal(fetched, true);
});

test('WebFetchTool：注入策略后非元数据域名照常抓取（策略不过度拦截）', async () => {
  const tool = new WebFetchTool({
    trustedTransport: true,
    ssrf: { policy: { metadataHosts: ['blocked.example'], internalSuffixes: [], ipv4Blocks: [] } },
    fetchDocument: async (url) => ({
      url,
      status: 200,
      contentType: 'text/plain',
      body: 'fine',
      truncated: false,
    }),
  });
  const result = await tool.handle(call('http://allowed.example/x'), {} as never);
  assert.equal(result.ok, true);
});

test('WebFetchTool rejects a custom transport without an explicit trust decision', async () => {
  let invoked = false;
  const tool = new WebFetchTool({ fetchDocument: async (url) => {
    invoked = true;
    return { url, status: 200, contentType: 'text/plain', body: 'ok', truncated: false };
  } });
  const result = await tool.handle(call('https://allowed.example/x'), {} as never);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /trustedTransport/);
  assert.equal(invoked, false);
});
