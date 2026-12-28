/**
 * cov-200b / browser 残余缺口：探测缺省、摘要/端点解析、CDP 动作缺参、Win32 安装目录缺省。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { BrowserActionRequest } from '../../../../src/contracts/ports/tool/browserAction/browserActionRequest.ts';
import { BrowserAvailability } from '../../../../src/kernel/adapters/browser/browserAvailability.ts';
import { BrowserNavigationGuard } from '../../../../src/kernel/adapters/browser/browserNavigationGuard.ts';
import { BrowserObservations } from '../../../../src/kernel/adapters/browser/browserObservations.ts';
import { CdpBrowserActions } from '../../../../src/kernel/adapters/browser/cdpBrowserActions.ts';
import { chromeLocator } from '../../../../src/kernel/adapters/browser/chromeLocator.ts';
import { DEFAULT_SSRF_POLICY } from '../../../../src/kernel/security/ssrfPolicy.ts';

test('BrowserAvailability：通过探测报告和版本地址验证候选摘要及端点解析', async () => {
  const report = await BrowserAvailability.probe();
  assert.equal(typeof report.available, 'boolean');

  assert.equal(BrowserAvailability.versionUrl('ws://127.0.0.1:9222'), 'http://127.0.0.1:9222/json/version');
  assert.equal(BrowserAvailability.versionUrl('wss://127.0.0.1:9222/session'), 'https://127.0.0.1:9222/json/version');
  const missing = async (searched: string[]) => BrowserAvailability.probe({
    env: {}, locate: () => ({ executable: null, searched }),
  });
  assert.ok((await missing([])).reason.endsWith('(无候选)'));
  assert.ok((await missing(['a', 'b'])).reason.endsWith('a / b'));
  const many = await missing(Array.from({ length: 9 }, (_, index) => `p${index}`));
  assert.ok(many.reason.endsWith('p7 …'));
  assert.equal(many.reason.includes('p8'), false);
});

test('BrowserNavigationGuard：注入 SSRF 策略时按注入值判定', async () => {
  const guard = new BrowserNavigationGuard({
    ssrf: {
      ...DEFAULT_SSRF_POLICY,
      allowPrivate: false,
      allowMetadata: false,
    },
  });
  assert.equal(await guard.denyReasonForRequest('data:text/plain,hi'), undefined);
  assert.match((await guard.denyReasonForRequest('http://169.254.169.254/latest')) ?? '', /egress 拦截/u);
});

test('BrowserObservations：console 事件缺 args 时不抛且记录类型', () => {
  const observations = new BrowserObservations();
  observations.console({ type: 'warn' });
  observations.console({ args: [{ value: 'plain' }, { description: 'obj' }, {}] });
  assert.match(observations.consoleOutput(), /warn/u);
});

test('ChromeLocator：win32 缺环境变量时回落到标准安装目录', () => {
  const candidates = chromeLocator.candidates({ platform: 'win32', env: {}, exists: () => false });
  assert.equal(candidates.some((candidate) => candidate.includes('C:\\Program Files')), true);
});

test('CdpBrowserActions：缺参动作给出可读失败，scroll/wait_for/aria 走缺省值', async () => {
  const requests: { method: string; params: unknown }[] = [];
  const client = {
    send: async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === 'Runtime.evaluate') {
        const expression = (params as { expression?: string }).expression ?? '';
        return { result: { value: expression.includes("? 'FOUND'") ? 'FOUND' : 'OK' } };
      }
      return {};
    },
  };
  const actions = new CdpBrowserActions({
    client: client as never,
    session: 's',
    navigate: async (url) => url,
    observations: new BrowserObservations(),
  });

  const goto = await actions.act({ kind: 'goto' } as BrowserActionRequest);
  assert.equal(goto.ok, false);
  const click = await actions.act({ kind: 'click' } as BrowserActionRequest);
  assert.equal(click.ok, false);
  const press = await actions.act({ kind: 'press' } as BrowserActionRequest);
  assert.equal(press.ok, false);
  const typed = await actions.act({ kind: 'type', selector: '#x' } as BrowserActionRequest);
  assert.equal(typed.ok, true);
  const typedNoSelector = await actions.act({ kind: 'type' } as BrowserActionRequest);
  assert.equal(typedNoSelector.ok, false);
  const scrolled = await actions.act({ kind: 'scroll' } as BrowserActionRequest);
  assert.equal(scrolled.ok, true);
  const waited = await actions.act({ kind: 'wait_for', selector: '#x' } as BrowserActionRequest);
  assert.equal(waited.ok, true);
  const aria = await actions.act({ kind: 'aria_snapshot' } as BrowserActionRequest);
  assert.equal(aria.ok, true);
  assert.equal(requests.some((request) => request.method === 'Runtime.evaluate'), true);
});
