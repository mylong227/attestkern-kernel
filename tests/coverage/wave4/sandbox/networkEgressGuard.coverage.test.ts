/**
 * `NetworkEgressGuard` 覆盖率补测（wave4 / sandbox）。
 *
 * 门禁本身是纯 TS（白名单后缀 + SSRF 策略 + fetch 包装）。**不发真实网络请求**：
 * `wrapFetch` 的原始 fetcher 是测试内桩，DNS 解析走 `lookup` 注入缝；
 * `PinnedFetch` 只负责把已复核地址交给 dispatcher，桩 fetcher 不会建连。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ResolvedSsrfPolicy } from '../../../../src/contracts/ports/security/ssrfPolicy/resolvedSsrfPolicy.ts';
import { EgressBlockedError } from '../../../../src/kernel/adapters/sandbox/egressBlockedError.ts';
import { NetworkEgressGuard } from '../../../../src/kernel/adapters/sandbox/networkEgressGuard.ts';
import { DEFAULT_SSRF_POLICY } from '../../../../src/kernel/security/ssrfPolicy.ts';

/** 白名单规整后便于断言的 guard：lookup 恒返回公网地址。 */
const publicGuard = (allowedHosts: readonly string[]): NetworkEgressGuard =>
  new NetworkEgressGuard({ allowedHosts, lookup: async () => ['93.184.216.34'] });

test('assertAllowed：白名单按主机后缀匹配，忽略端口/大小写/协议/路径', () => {
  const guard = publicGuard(['HTTPS://Example.COM/ignored', 'foo.test:8080']);
  assert.doesNotThrow(() => guard.assertAllowed('http://example.com/'));
  assert.doesNotThrow(() => guard.assertAllowed('https://api.example.com/v1'));
  assert.doesNotThrow(() => guard.assertAllowed(new URL('http://foo.test:8080/path')));
  assert.throws(() => guard.assertAllowed('http://example.org/'), EgressBlockedError);
  assert.throws(() => guard.assertAllowed('http://notexample.com/'), /不在白名单/u);
  assert.throws(
    () => guard.assertAllowed(new URL('http://example.com.evil.test/')),
    /不在白名单/u,
  );
});

test('assertAllowed：非法 URL 与空主机按未命中白名单 fail-closed 拒绝', () => {
  const guard = publicGuard(['example.com']);
  assert.throws(() => guard.assertAllowed('not a url'), /不在白名单/u);
  assert.throws(() => guard.assertAllowed('http:///path'), /不在白名单/u);
  assert.throws(() => guard.assertAllowed('file:///etc/passwd'), /不在白名单/u);
});

test('assertAllowed：私网/链路本地/元数据/内网域名即使进白名单也拒绝（SSRF 优先）', () => {
  const hosts = [
    '10.1.2.3',
    '127.0.0.1',
    '172.20.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.169.254',
    'metadata.google.internal',
    'db.corp',
    'printer.local',
    'localhost',
  ];
  const guard = publicGuard(hosts);
  for (const host of hosts) {
    assert.throws(
      () => guard.assertAllowed(`http://${host}/`),
      /SSRF 策略拒绝（私有\/链路本地地址）/u,
      host,
    );
  }
});

test('assertAllowed：IPv6（含 IPv4-mapped 等价写法）按共享 IP 分类器拦截', () => {
  const guard = publicGuard(['::1', '::ffff:169.254.169.254', 'fd00:ec2::254', 'fe80::1']);
  for (const host of ['[::1]', '[::ffff:169.254.169.254]', '[fd00:ec2::254]', '[fe80::1]']) {
    assert.throws(() => guard.assertAllowed(`http://${host}/`), /SSRF 策略拒绝/u, host);
  }
});

test('assertAllowed：blockPrivateRanges=false 时允许白名单内的私网（显式信任本地场景）', () => {
  const guard = new NetworkEgressGuard({
    allowedHosts: ['127.0.0.1', 'localhost'],
    blockPrivateRanges: false,
    lookup: async () => ['127.0.0.1'],
  });
  assert.doesNotThrow(() => guard.assertAllowed('http://127.0.0.1:8080/'));
  assert.doesNotThrow(() => guard.assertAllowed('http://localhost/'));
});

test('assertAllowed：自定义 SSRF 策略表替换默认元数据主机与内网后缀', () => {
  const policy: ResolvedSsrfPolicy = {
    metadataHosts: ['meta.custom'],
    internalSuffixes: ['.corp'],
    ipv4Blocks: DEFAULT_SSRF_POLICY.ipv4Blocks,
  };
  const guard = new NetworkEgressGuard({
    allowedHosts: ['meta.custom', 'db.corp', 'plain.test'],
    policy,
    lookup: async () => ['93.184.216.34'],
  });
  assert.throws(() => guard.assertAllowed('http://meta.custom/'), /SSRF/u);
  assert.throws(() => guard.assertAllowed('http://db.corp/'), /SSRF/u);
  assert.doesNotThrow(() => guard.assertAllowed('http://plain.test/'));

  const emptyMetadata: ResolvedSsrfPolicy = {
    metadataHosts: [],
    internalSuffixes: [],
    ipv4Blocks: DEFAULT_SSRF_POLICY.ipv4Blocks,
  };
  const widened = new NetworkEgressGuard({
    allowedHosts: ['meta.custom', 'db.corp'],
    policy: emptyMetadata,
    lookup: async () => ['93.184.216.34'],
  });
  assert.doesNotThrow(() => widened.assertAllowed('http://meta.custom/'));
  assert.doesNotThrow(() => widened.assertAllowed('http://db.corp/'));
});

test('assertAllowedResolved：字面量公网 IP 直接放行；解析到私网/失败/空表/非 IP 一律拒绝', async () => {
  const literal = publicGuard(['93.184.216.34']);
  await literal.assertAllowedResolved('http://93.184.216.34/');

  const rebinding = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => ['10.0.0.5'],
  });
  await assert.rejects(rebinding.assertAllowedResolved('http://example.com/'), /域名解析命中私网/u);

  const broken = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => {
      throw new Error('dns down');
    },
  });
  await assert.rejects(broken.assertAllowedResolved('http://example.com/'), /DNS 解析失败/u);

  const empty = new NetworkEgressGuard({ allowedHosts: ['example.com'], lookup: async () => [] });
  await assert.rejects(empty.assertAllowedResolved('http://example.com/'), /DNS 无地址/u);

  const notIp = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    lookup: async () => ['not-an-ip'],
  });
  await assert.rejects(notIp.assertAllowedResolved('http://example.com/'), /非 IP 地址/u);

  await assert.rejects(
    new NetworkEgressGuard({ allowedHosts: [], lookup: async () => ['93.184.216.34'] }).assertAllowedResolved(
      'http://example.com/',
    ),
    /不在白名单/u,
  );
});

test('assertAllowedResolved：blockPrivateRanges=false 时解析到私网也放行', async () => {
  const guard = new NetworkEgressGuard({
    allowedHosts: ['example.com'],
    blockPrivateRanges: false,
    lookup: async () => ['10.0.0.5'],
  });
  await guard.assertAllowedResolved('http://example.com/');
});

test('wrapFetch：无重定向的 200 直接返回响应体', async () => {
  const guard = publicGuard(['example.com']);
  const calls: Request[] = [];
  const fetcher: typeof fetch = async (input) => {
    calls.push(new Request(input));
    return new Response('ok', { status: 200 });
  };
  const response = await guard.wrapFetch(fetcher)('http://example.com/');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'http://example.com/');
});

test('wrapFetch：302 同源重定向逐跳复检并返回最终响应（body 被取消）', async () => {
  const guard = publicGuard(['example.com']);
  const methods: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const request = new Request(input);
    methods.push(request.method);
    return methods.length === 1
      ? new Response('redirecting', { status: 302, headers: { location: '/next' } })
      : new Response('final', { status: 200 });
  };
  const response = await guard.wrapFetch(fetcher)('http://example.com/start');
  assert.equal(await response.text(), 'final');
  assert.equal(methods.length, 2);
});

test('wrapFetch：Location 缺失或非重定向状态直接透传响应', async () => {
  const guard = publicGuard(['example.com']);
  const noLocation: typeof fetch = async () => new Response('x', { status: 302 });
  assert.equal((await guard.wrapFetch(noLocation)('http://example.com/')).status, 302);

  const okWithLocation: typeof fetch = async () =>
    new Response('y', { status: 200, headers: { location: '/elsewhere' } });
  assert.equal((await guard.wrapFetch(okWithLocation)('http://example.com/')).status, 200);
});

test('wrapFetch：redirect=manual 不跟随；redirect=error 直接拒绝', async () => {
  const guard = publicGuard(['example.com']);
  const redirecting: typeof fetch = async () =>
    new Response(null, { status: 302, headers: { location: '/next' } });
  const manual = await guard.wrapFetch(redirecting)(
    new Request('http://example.com/', { redirect: 'manual' }),
  );
  assert.equal(manual.status, 302);

  await assert.rejects(
    guard.wrapFetch(redirecting)(new Request('http://example.com/', { redirect: 'error' })),
    /禁止继续重定向/u,
  );
});

test('wrapFetch：重定向环超过 5 跳即拒绝（不发第 6 次请求）', async () => {
  const guard = publicGuard(['example.com']);
  let calls = 0;
  const loop: typeof fetch = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: '/loop' } });
  };
  await assert.rejects(guard.wrapFetch(loop)('http://example.com/loop'), /禁止继续重定向/u);
  assert.equal(calls, 6);
});

test('wrapFetch：303/301 POST 改写成 GET，并清掉实体头', async () => {
  for (const status of [303, 301] as const) {
    const guard = publicGuard(['example.com']);
    const seen: Request[] = [];
    const fetcher: typeof fetch = async (input) => {
      seen.push(new Request(input));
      return seen.length === 1
        ? new Response(null, { status, headers: { location: '/next' } })
        : new Response('done');
    };
    const response = await guard.wrapFetch(fetcher)(
      new Request('http://example.com/', {
        method: 'POST',
        body: 'payload',
        headers: { 'content-type': 'text/plain' },
      }),
    );
    assert.equal(await response.text(), 'done');
    assert.equal(seen[1]?.method, 'GET');
    assert.equal(seen[1]?.headers.has('content-type'), false);
  }
});

test('wrapFetch：307 带请求体重定向禁止重放；跨源非 GET 重定向拒绝', async () => {
  const guard = publicGuard(['example.com', 'second.test']);
  const withBody: typeof fetch = async () =>
    new Response(null, { status: 307, headers: { location: '/again' } });
  await assert.rejects(
    guard.wrapFetch(withBody)(new Request('http://example.com/', { method: 'POST', body: 'x' })),
    /禁止重放请求体/u,
  );

  const crossOrigin: typeof fetch = async () =>
    new Response(null, { status: 307, headers: { location: 'https://second.test/' } });
  await assert.rejects(
    guard.wrapFetch(crossOrigin)(new Request('http://example.com/', { method: 'DELETE' })),
    /跨源写操作/u,
  );
});

test('wrapFetch：跨源 GET 丢弃授权头与凭据；同源 DELETE 保留', async () => {
  const guard = publicGuard(['example.com', 'second.test']);
  const seen: Request[] = [];
  const fetcher: typeof fetch = async (input) => {
    seen.push(new Request(input));
    return seen.length === 1
      ? new Response(null, { status: 302, headers: { location: 'https://second.test/' } })
      : new Response('ok');
  };
  await guard.wrapFetch(fetcher)(
    new Request('http://example.com/', { headers: { authorization: 'Bearer secret' } }),
  );
  assert.equal(seen[1]?.headers.has('authorization'), false);
  assert.equal(seen[1]?.credentials, 'omit');

  const sameOriginSeen: Request[] = [];
  const sameOrigin: typeof fetch = async (input) => {
    sameOriginSeen.push(new Request(input));
    return sameOriginSeen.length === 1
      ? new Response(null, { status: 301, headers: { location: '/next' } })
      : new Response('ok');
  };
  const response = await guard.wrapFetch(sameOrigin)(
    new Request('http://example.com/', { method: 'DELETE' }),
  );
  assert.equal(await response.text(), 'ok');
  assert.equal(sameOriginSeen[1]?.method, 'DELETE', '同源非 GET 重定向保留方法');
});

test('wrapFetch：已 abort 的信号在发起前抛错；原始 fetch 失败向上抛', async () => {
  const guard = publicGuard(['example.com']);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    guard.wrapFetch(async () => new Response('x'))(
      new Request('http://example.com/', { signal: controller.signal }),
    ),
    /abort/u,
  );

  await assert.rejects(
    guard.wrapFetch(async () => {
      throw new Error('network down');
    })('http://example.com/'),
    /network down/u,
  );
});

test('wrapFetch：重定向目标落入私网/白名单外时复检拒绝', async () => {
  const guard = publicGuard(['example.com']);
  const privateRedirect: typeof fetch = async () =>
    new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/' } });
  await assert.rejects(
    guard.wrapFetch(privateRedirect)('http://example.com/'),
    /SSRF 策略拒绝/u,
  );
});

test('parseAllowList：逗号分隔、trim、过滤空项；undefined/空白返回空数组', () => {
  assert.deepEqual(NetworkEgressGuard.parseAllowList(undefined), []);
  assert.deepEqual(NetworkEgressGuard.parseAllowList('   '), []);
  assert.deepEqual(NetworkEgressGuard.parseAllowList(' a.test , ,b.test, '), ['a.test', 'b.test']);
});

test('COVERAGE：诚实声明只覆盖 globalThis.fetch，shell 子进程不在此咽喉', () => {
  assert.deepEqual(NetworkEgressGuard.COVERAGE.surfaces, ['globalThis.fetch']);
  assert.equal(NetworkEgressGuard.COVERAGE.shellSubprocessGuarded, false);
  assert.match(NetworkEgressGuard.COVERAGE.basis, /shell 子进程/u);
});
