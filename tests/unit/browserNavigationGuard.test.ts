/**
 * 浏览器导航出站守卫（2026-11-07 审计 P0 回归）。
 *
 * 判据：浏览器与 web_fetch 同一套 SSRF/egress 地板——
 *  - 云元数据 / 回环 / 私网 IP 一律拒绝；
 *  - `file:` 等本地协议拒绝（浏览器会把本地文件渲染进截图/AX 树）；
 *  - `data:` 放行（无网络、无文件系统读取）；公网 https 放行。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BrowserNavigationGuard } from '../../src/kernel/adapters/browser/browserNavigationGuard.ts';

test('BrowserNavigationGuard：云元数据 / 回环 / file: 一律拒绝', async () => {
  const guard = new BrowserNavigationGuard({ ssrf: { allowPrivate: false, allowMetadata: false } });
  assert.match(
    (await guard.denyReasonOf('http://169.254.169.254/latest/meta-data')) ?? '',
    /egress 拦截/u,
  );
  assert.match((await guard.denyReasonOf('http://127.0.0.1:8080/admin')) ?? '', /egress 拦截/u);
  assert.match((await guard.denyReasonOf('http://10.0.0.5/')) ?? '', /egress 拦截/u);
  assert.match(
    (await guard.denyReasonOf('file:///C:/Windows/win.ini')) ?? '',
    /不支持的地址协议/u,
  );
  assert.match((await guard.denyReasonOf('ftp://example.com/x')) ?? '', /不支持的地址协议/u);
  assert.match((await guard.denyReasonOf('http://user:pass@example.com/')) ?? '', /egress 拦截/u);
});

test('BrowserNavigationGuard：data: 与公网地址放行', async () => {
  const guard = new BrowserNavigationGuard({ ssrf: { allowPrivate: false, allowMetadata: false } });
  assert.equal(await guard.denyReasonOf('data:text/html,<h1>hi</h1>'), undefined);
  // IP 字面量在同步段判定，不做 DNS（测试零网络）。
  assert.equal(await guard.denyReasonOf('https://93.184.216.34/'), undefined);
});

test('BrowserNavigationGuard：显式允许私网时才放行回环（本地演示场景）', async () => {
  const guard = new BrowserNavigationGuard({ ssrf: { allowPrivate: true, allowMetadata: false } });
  assert.equal(await guard.denyReasonOf('http://127.0.0.1:5173/'), undefined);
  // 元数据地址与 allowPrivate 无关：恒拦。
  assert.match(
    (await guard.denyReasonOf('http://169.254.169.254/latest/meta-data')) ?? '',
    /egress 拦截/u,
  );
});
