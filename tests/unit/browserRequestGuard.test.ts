/**
 * 浏览器**页面内请求**守卫判据（2026-11-08 收口）。
 *
 * 背景：导航守卫只判 `goto` 的目标 URL；页面脚本随后访问内网/云元数据时会完全绕过它。
 * 本套用例锁住：
 *  1. CDP `Fetch` 拦截：命中 egress 的请求 `failRequest(BlockedByClient)`，放行的 `continueRequest`；
 *  2. Playwright `route`：拒绝用 `abort('blockedbyclient')`，放行用 `continue()`；
 *  3. 协议面：`data:`/`blob:`/`about:` 放行（不产生出站），`file:` 拒绝；
 *  4. fail-closed：判定抛错 ⇒ 拒绝；拒绝判定按 URL 缓存、允许判定每次重判（DNS rebinding）；
 *  5. `Fetch` 域不可用 ⇒ 返回 false（导航层守卫仍在，不假装已拦截）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BrowserNavigationGuard } from '../../src/kernel/adapters/browser/browserNavigationGuard.ts';
import {
  BrowserRequestGuard,
  type PlaywrightRouteLike,
} from '../../src/kernel/adapters/browser/browserRequestGuard.ts';
import type { CdpClient } from '../../src/kernel/adapters/browser/cdpClient.ts';

/** 云元数据地址（同步判内网，不触发 DNS）。 */
const METADATA_URL = 'http://169.254.169.254/latest/meta-data';
/** 公网 IP 字面量（跳过 DNS，便于确定性判定）。 */
const PUBLIC_URL = 'http://93.184.216.34/index.html';

/** CDP 假客户端：记录 send 调用并保存事件监听。 */
class FakeCdp {
  public readonly sends: { method: string; params: unknown; sessionId?: string | undefined }[] = [];
  private readonly listeners = new Map<string, ((params: unknown) => void)[]>();
  public failEnable = false;

  public readonly client = {
    send: async (method: string, params: unknown, sessionId?: string): Promise<unknown> => {
      this.sends.push({ method, params, sessionId });
      if (method === 'Fetch.enable' && this.failEnable) throw new Error('Fetch domain unavailable');
      return undefined;
    },
    on: (method: string, listener: (params: unknown) => void): (() => void) => {
      const list = this.listeners.get(method) ?? [];
      list.push(listener);
      this.listeners.set(method, list);
      return () => undefined;
    },
  } as unknown as CdpClient;

  /** 触发一条 `Fetch.requestPaused`。 */
  public emitPaused(params: unknown): void {
    for (const listener of this.listeners.get('Fetch.requestPaused') ?? []) listener(params);
  }

  /** 取某方法的调用参数。 */
  public paramsOf(method: string): unknown[] {
    return this.sends.filter((send) => send.method === method).map((send) => send.params);
  }
}

/** 等异步事件处理落地（handler 是 fire-and-forget）。 */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

/** 造一个真实导航守卫（SSRF 走内置地板；IP 字面量不触发 DNS）。 */
const realGuard = (): BrowserNavigationGuard => new BrowserNavigationGuard({});

test('CDP：命中 egress 的页面内请求被 failRequest 拦下，放行请求 continueRequest', async () => {
  const fake = new FakeCdp();
  const guard = new BrowserRequestGuard(realGuard());
  assert.equal(await guard.attachCdp(fake.client, 'session-1'), true);
  const enable = fake.sends.find((send) => send.method === 'Fetch.enable');
  assert.deepEqual(enable?.params, {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  });
  assert.equal(enable?.sessionId, 'session-1');

  fake.emitPaused({ requestId: 'r1', request: { url: METADATA_URL }, resourceType: 'Fetch' });
  await settle();
  assert.deepEqual(fake.paramsOf('Fetch.failRequest'), [
    { requestId: 'r1', errorReason: 'BlockedByClient' },
  ]);

  fake.emitPaused({ requestId: 'r2', request: { url: PUBLIC_URL }, resourceType: 'Image' });
  await settle();
  assert.deepEqual(fake.paramsOf('Fetch.continueRequest'), [{ requestId: 'r2' }]);
});

test('CDP：Fetch 域不可用 ⇒ 返回 false（不假装已拦截）', async () => {
  const fake = new FakeCdp();
  fake.failEnable = true;
  const guard = new BrowserRequestGuard(realGuard());
  assert.equal(await guard.attachCdp(fake.client, undefined), false);
});

test('协议面：data/blob/about 放行，file 拒绝（本地文件不得进截图/AX 树）', async () => {
  const guard = new BrowserRequestGuard(realGuard());
  assert.equal(await guard.verdictOf('data:text/html,<h1>x</h1>'), undefined);
  assert.equal(await guard.verdictOf('blob:https://example.com/abc'), undefined);
  assert.equal(await guard.verdictOf('about:blank'), undefined);
  assert.match((await guard.verdictOf('file:///C:/Windows/win.ini')) ?? '', /协议/u);
});

test('Playwright：route 拒绝用 abort，放行用 continue', async () => {
  const guard = new BrowserRequestGuard(realGuard());
  let handler: ((route: PlaywrightRouteLike) => void | Promise<void>) | undefined;
  const page = {
    route: async (
      _pattern: string,
      routeHandler: (route: PlaywrightRouteLike) => void | Promise<void>,
    ): Promise<void> => {
      handler = routeHandler;
    },
  };
  assert.equal(await guard.attachPlaywright(page), true);
  assert.ok(handler !== undefined);

  const calls: string[] = [];
  const makeRoute = (url: string): PlaywrightRouteLike => ({
    request: () => ({ url: () => url }),
    continue: async () => {
      calls.push(`continue:${url}`);
    },
    abort: async (code?: string) => {
      calls.push(`abort:${code ?? ''}:${url}`);
    },
  });
  await handler(makeRoute(METADATA_URL));
  await handler(makeRoute(PUBLIC_URL));
  assert.deepEqual(calls, [`abort:blockedbyclient:${METADATA_URL}`, `continue:${PUBLIC_URL}`]);
});

test('fail-closed：判定抛错 ⇒ 拒绝（DNS 故障不能变成放行）', async () => {
  const broken = {
    denyReasonForRequest: async (): Promise<string | undefined> => {
      throw new Error('dns down');
    },
  } as unknown as BrowserNavigationGuard;
  const guard = new BrowserRequestGuard(broken);
  const reason = await guard.verdictOf('http://internal.example/');
  assert.match(reason ?? '', /判定异常|fail-closed/u);
});

test('判定缓存：拒绝只判一次；允许每次重判（DNS rebinding 防线，2026-12-12 CR5）', async () => {
  let allowCalls = 0;
  const permissive = {
    denyReasonForRequest: async (): Promise<string | undefined> => {
      allowCalls += 1;
      return undefined;
    },
  } as unknown as BrowserNavigationGuard;
  const allowing = new BrowserRequestGuard(permissive);
  assert.equal(await allowing.verdictOf(PUBLIC_URL), undefined);
  assert.equal(await allowing.verdictOf(PUBLIC_URL), undefined);
  assert.equal(allowCalls, 2, '允许判定不得缓存：域名可在两次请求之间改解析');

  let denyCalls = 0;
  const denying = {
    denyReasonForRequest: async (): Promise<string | undefined> => {
      denyCalls += 1;
      return 'egress 拒绝：内网地址';
    },
  } as unknown as BrowserNavigationGuard;
  const blocked = new BrowserRequestGuard(denying);
  assert.match((await blocked.verdictOf(METADATA_URL)) ?? '', /egress 拒绝/u);
  assert.match((await blocked.verdictOf(METADATA_URL)) ?? '', /egress 拒绝/u);
  assert.equal(denyCalls, 1, '拒绝可缓存（重复子资源不做重复 DNS）');
});

test('DNS rebinding：同一 URL 先解析公网后改内网 ⇒ 第二次必须重判并拒绝', async () => {
  let resolved = 0;
  const rebinding = {
    denyReasonForRequest: async (): Promise<string | undefined> => {
      resolved += 1;
      return resolved === 1 ? undefined : 'egress 拒绝：解析到内网地址';
    },
  } as unknown as BrowserNavigationGuard;
  const guard = new BrowserRequestGuard(rebinding);
  assert.equal(await guard.verdictOf('http://rebind.example/x'), undefined);
  assert.match((await guard.verdictOf('http://rebind.example/x')) ?? '', /内网/u);
});
