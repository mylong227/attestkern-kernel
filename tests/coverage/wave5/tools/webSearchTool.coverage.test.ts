/**
 * 覆盖补测：`adapters/tool/web/webSearchTool.ts`（网络搜索工具）。
 *
 * 搜索实现全部注入（函数式 `search` 或结构化 `provider`），不打网络。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WebSearchTool } from '../../../../src/kernel/adapters/tool/web/webSearchTool.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { WebSearchProvider, WebSearchResult } from '../../../../src/contracts/ports/tool/webSearchProvider.ts';

const context: ToolContext = { sessionId: 'sess-search', workspaceRoot: process.cwd() };
const call = (args: Record<string, unknown> = { query: 'attestkern' }): ToolCall => ({
  id: 'call-search',
  name: 'web_search',
  arguments: args,
});

const providerOf = (results: readonly WebSearchResult[]): WebSearchProvider => ({
  name: 'stub',
  search: () => Promise.resolve(results),
});

test('工具定义：query 必填、名称来自 TOOL_NAMES', () => {
  const tool = new WebSearchTool();
  assert.equal(tool.definition.name, 'web_search');
  assert.deepEqual(tool.definition.parameters.required, ['query']);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['query']);
});

test('provider：空结果 ⇒ 明确提示「没有搜索结果」', async () => {
  const tool = new WebSearchTool({ provider: providerOf([]) });
  const result = await tool.handle(call(), context);
  assert.deepEqual(result, { callId: 'call-search', ok: true, output: '（没有搜索结果）' });
});

test('provider：结果逐条渲染序号/标题/链接/摘要；空摘要与缺摘要不占行', async () => {
  const tool = new WebSearchTool({
    provider: providerOf([
      { title: '一', url: 'https://a.example/1', snippet: '摘要一' },
      { title: '二', url: 'https://a.example/2', snippet: '' },
      { title: '三', url: 'https://a.example/3' },
    ]),
  });
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, true);
  assert.equal(
    result.output,
    ['1. 一\n   https://a.example/1\n   摘要一', '2. 二\n   https://a.example/2', '3. 三\n   https://a.example/3'].join(
      '\n',
    ),
  );
});

test('provider 优先于 search（两者都注入时只用 provider）', async () => {
  let searchCalls = 0;
  const tool = new WebSearchTool({
    provider: providerOf([{ title: 'p', url: 'https://p.example' }]),
    search: () => {
      searchCalls += 1;
      return Promise.resolve('from-search');
    },
  });
  const result = await tool.handle(call(), context);
  assert.match(String(result.output), /https:\/\/p\.example/);
  assert.equal(searchCalls, 0);
});

test('provider 抛错 ⇒ ok:false 且错误文案归一', async () => {
  const tool = new WebSearchTool({
    provider: {
      name: 'boom',
      search: () => Promise.reject(new Error('provider down')),
    },
  });
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'provider down');
});

test('未配置 provider / search ⇒ 明确失败（不静默）', async () => {
  const tool = new WebSearchTool();
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /未配置搜索服务/);
});

test('search：注入函数式实现 ⇒ 直接回传其文本；缺 query 时传空串', async () => {
  const queries: string[] = [];
  const tool = new WebSearchTool({
    search: (query) => {
      queries.push(query);
      return Promise.resolve(`result for ${query}`);
    },
  });
  const result = await tool.handle(call({}), context);
  assert.deepEqual(result, { callId: 'call-search', ok: true, output: 'result for ' });
  assert.deepEqual(queries, ['']);
});

test('search 抛错 ⇒ ok:false 且错误文案归一', async () => {
  const tool = new WebSearchTool({
    search: () => Promise.reject('plain failure'),
  });
  const result = await tool.handle(call(), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'plain failure');
});
