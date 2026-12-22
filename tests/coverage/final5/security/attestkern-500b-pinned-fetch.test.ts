/**
 * 覆盖补收口（批次 500b）：`security/pinnedFetch.ts` 的 DNS 钉扎回调查询。
 *
 * 为什么单独一份文件：要走到 `Agent({connect:{lookup}})` 里的三条回调查询分支，
 * 必须让 undici 的 `Agent` 变成可捕获构造参数的桩（真实 Agent 不暴露 connect 选项）。
 * 桩只替换 `Agent` 构造器，fetch 本身仍是测试注入的假实现——全程零出网、零建连。
 */
import assert from 'node:assert/strict';
import { test,vi } from 'vitest';

const state = vi.hoisted(() => ({
  failCleanup: false,
  options: undefined as
    | {
        readonly connect: {
          readonly lookup: (
            hostname: string,
            options: { readonly family?: number; readonly all?: boolean },
            callback: (error: Error | null, addressOrList?: string | readonly { address: string; family: number }[], family?: number) => void,
          ) => void;
        };
      }
    | undefined,
}));

vi.mock('undici', () => ({
  Agent: class {
    public constructor(options: unknown) {
      state.options = options as typeof state.options;
    }
    public async close(): Promise<void> {
      if (state.failCleanup) throw new Error('close failed');
      return undefined;
    }
    public async destroy(): Promise<void> {
      if (state.failCleanup) throw new Error('destroy failed');
      return undefined;
    }
  },
  fetch: (): never => {
    throw new Error('unexpected undici.fetch call');
  },
}));

import { pinnedFetch } from '../../../../src/kernel/security/pinnedFetch.ts';

test('连接清理错误不会覆盖成功响应或原始请求异常', async () => {
  state.failCleanup = true;
  try {
    const url = 'https://example.invalid';
    const response = await pinnedFetch.run(url, {}, ['127.0.0.1'], async () => new Response('retained'));
    assert.equal(await response.text(), 'retained');
    const original = new Error('request failed');
    await assert.rejects(pinnedFetch.run(url, {}, ['127.0.0.1'], () => Promise.reject(original)), original);
  } finally {
    state.failCleanup = false;
  }
});

/** 取当前桩 Agent 的 lookup。 */
const lookupOf = (): NonNullable<typeof state.options>['connect']['lookup'] => {
  assert.ok(state.options !== undefined, 'Agent 构造参数必须被捕获');
  return state.options.connect.lookup;
};

test('PinnedFetch：lookup 按 family 过滤、all 返回全量、无匹配报错', async () => {
  const response = await pinnedFetch.run('https://example.invalid', {}, ['127.0.0.1', '::1'], async () =>
    new Response('ok'),
  );
  assert.equal(await response.text(), 'ok');
  const lookup = lookupOf();

  const ipv4 = new Promise<string>((resolve) => {
    lookup('example.invalid', { family: 4 }, (_error, address) => {
      resolve(String(address));
    });
  });
  assert.equal(await ipv4, '127.0.0.1');

  const ipv6 = new Promise<string>((resolve) => {
    lookup('example.invalid', { family: 6 }, (_error, address) => {
      resolve(String(address));
    });
  });
  assert.equal(await ipv6, '::1');

  const all = new Promise<number>((resolve) => {
    lookup('example.invalid', { all: true }, (_error, list) => {
      resolve(Array.isArray(list) ? list.length : -1);
    });
  });
  assert.equal(await all, 2);
});

test('PinnedFetch：无已验证地址与 family 全不匹配都拒绝建连', async () => {
  await pinnedFetch.run('https://example.invalid', {}, [], async () => new Response('ok'));
  const emptyLookup = lookupOf();
  const emptyError = await new Promise<Error | null>((resolve) => {
    emptyLookup('example.invalid', {}, (error) => {
      resolve(error);
    });
  });
  assert.match(String(emptyError?.message), /没有已验证的地址/u);

  await pinnedFetch.run('https://example.invalid', {}, ['::1'], async () => new Response('ok'));
  const v6Only = lookupOf();
  const mismatch = await new Promise<Error | null>((resolve) => {
    v6Only('example.invalid', { family: 4 }, (error) => {
      resolve(error);
    });
  });
  assert.match(String(mismatch?.message), /没有已验证的地址/u);
});

test('PinnedFetch：底层 fetch 抛错时原样上抛（dispatcher 已销毁）', async () => {
  const failing = async (): Promise<Response> => {
    throw new Error('connect failed');
  };
  await assert.rejects(
    () => pinnedFetch.run('https://example.invalid', {}, ['127.0.0.1'], failing as typeof fetch),
    /connect failed/u,
  );
});
