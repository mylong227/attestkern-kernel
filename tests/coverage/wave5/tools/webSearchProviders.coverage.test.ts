/**
 * 覆盖补测：内置搜索 provider（Tavily / Brave）。
 *
 * `fetch` 全部注入桩，不打网络；覆盖成功映射、缺省字段、条数上限、HTTP 失败与空结果。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TavilyWebSearch } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/tavilyWebSearch.ts';
import { BraveWebSearch } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/braveWebSearch.ts';
import { MAX_RESULTS } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/webSearchProvidersValues.ts';

interface FetchCall {
  readonly input: unknown;
  readonly init: RequestInit | undefined;
}

const jsonResponse = (body: unknown, ok = true, status = 200): Response =>
  ({ ok, status, json: () => Promise.resolve(body) }) as unknown as Response;

const fetchOf = (response: Response): { readonly fetchImpl: typeof fetch; readonly calls: FetchCall[] } => {
  const calls: FetchCall[] = [];
  const impl = (input: unknown, init?: RequestInit): Promise<Response> => {
    calls.push({ input, init });
    return Promise.resolve(response);
  };
  return { fetchImpl: impl as unknown as typeof fetch, calls };
};

test('Tavily：POST 请求体含 api_key/query/上限与基础搜索深度；结果映射与缺省字段', async () => {
  const { fetchImpl, calls } = fetchOf(
    jsonResponse({
      results: [
        { title: '标题', url: 'https://a.example', content: '摘要' },
        { url: 'https://b.example' },
        { title: '无内容', url: 'https://c.example', content: '' },
      ],
    }),
  );
  const provider = new TavilyWebSearch('tvly-key', fetchImpl);
  assert.equal(provider.name, 'tavily');
  const results = await provider.search('attestkern');
  assert.deepEqual(results, [
    { title: '标题', url: 'https://a.example', snippet: '摘要' },
    { title: '(无标题)', url: 'https://b.example' },
    { title: '无内容', url: 'https://c.example', snippet: '' },
  ]);
  const first = calls[0];
  assert.ok(first !== undefined);
  assert.equal(first.init?.method, 'POST');
  assert.deepEqual(first.init?.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(String(first.init?.body)), {
    api_key: 'tvly-key',
    query: 'attestkern',
    max_results: MAX_RESULTS,
    search_depth: 'basic',
  });
  assert.equal(first.init?.signal instanceof AbortSignal, true);
});

test('Tavily：results 缺省 ⇒ 空数组；超过上限截断到 MAX_RESULTS', async () => {
  const empty = new TavilyWebSearch('k', fetchOf(jsonResponse({})).fetchImpl);
  assert.deepEqual(await empty.search('q'), []);

  const many = Array.from({ length: MAX_RESULTS + 4 }, (_, index) => ({
    title: `t${String(index)}`,
    url: `https://x/${String(index)}`,
  }));
  const capped = new TavilyWebSearch('k', fetchOf(jsonResponse({ results: many })).fetchImpl);
  const results = await capped.search('q');
  assert.equal(results.length, MAX_RESULTS);
  assert.equal(results[0]?.title, 't0');
});

test('Tavily：HTTP 非 2xx ⇒ 抛出带状态码的 AttestError', async () => {
  const provider = new TavilyWebSearch('k', fetchOf(jsonResponse({}, false, 429)).fetchImpl);
  await assert.rejects(provider.search('q'), /Tavily 搜索失败：HTTP 429/);
});

test('Brave：GET URL 带 q/count 与订阅头；结果映射与缺省字段', async () => {
  const { fetchImpl, calls } = fetchOf(
    jsonResponse({
      web: {
        results: [
          { title: '标题', url: 'https://a.example', description: '描述' },
          { url: 'https://b.example' },
          { title: '空描述', url: 'https://c.example', description: '' },
        ],
      },
    }),
  );
  const provider = new BraveWebSearch('brave-key', fetchImpl);
  assert.equal(provider.name, 'brave');
  const results = await provider.search('attestkern kernel');
  assert.deepEqual(results, [
    { title: '标题', url: 'https://a.example', snippet: '描述' },
    { title: '(无标题)', url: 'https://b.example' },
    { title: '空描述', url: 'https://c.example', snippet: '' },
  ]);

  const call = calls[0];
  assert.ok(call !== undefined);
  const url = call.input as URL;
  assert.equal(url.searchParams.get('q'), 'attestkern kernel');
  assert.equal(url.searchParams.get('count'), String(MAX_RESULTS));
  assert.deepEqual(call.init?.headers, {
    Accept: 'application/json',
    'X-Subscription-Token': 'brave-key',
  });
  assert.equal(call.init?.signal instanceof AbortSignal, true);
});

test('Brave：web/results 缺省 ⇒ 空数组；超过上限截断；HTTP 失败抛错', async () => {
  const empty = new BraveWebSearch('k', fetchOf(jsonResponse({})).fetchImpl);
  assert.deepEqual(await empty.search('q'), []);

  const many = Array.from({ length: MAX_RESULTS + 3 }, (_, index) => ({
    title: `t${String(index)}`,
    url: `https://x/${String(index)}`,
  }));
  const capped = new BraveWebSearch('k', fetchOf(jsonResponse({ web: { results: many } })).fetchImpl);
  assert.equal((await capped.search('q')).length, MAX_RESULTS);

  const failing = new BraveWebSearch('k', fetchOf(jsonResponse({}, false, 500)).fetchImpl);
  await assert.rejects(failing.search('q'), /Brave 搜索失败：HTTP 500/);
});
