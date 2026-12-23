/**
 * `BrowserActTool` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 执行体全部经 `session` / `playwrightFactory` / `cdpFactory` 注入，不启动真实浏览器。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { BrowserActionRequest } from '../../../../src/contracts/ports/tool/browserAction/browserActionRequest.ts';
import type { BrowserActionResult } from '../../../../src/contracts/ports/tool/browserAction/browserActionResult.ts';
import type { BrowserLimits } from '../../../../src/contracts/ports/config/runtimeLimits/browserLimits.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { BrowserActTool } from '../../../../src/kernel/adapters/tool/browser/browserActTool.ts';
import { BrowserSession } from '../../../../src/kernel/adapters/browser/browserSession.ts';
import { PlaywrightBrowserSession } from '../../../../src/kernel/adapters/browser/playwrightBrowserSession.ts';

const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'act-1',
  name: 'browser_act',
  arguments: args,
});

const contextOf = (): ToolContext => ({ sessionId: 's', workspaceRoot: '' });

const limitsOf = (idleCloseMs: number): BrowserLimits => ({
  actionTimeoutMs: 30_000,
  loadTimeoutMs: 30_000,
  commandTimeoutMs: 30_000,
  connectTimeoutMs: 5_000,
  launchTimeoutMs: 5_000,
  probeTimeoutMs: 2_000,
  idleCloseMs,
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

class FakeActionPort {
  public readonly requests: BrowserActionRequest[] = [];
  public result: BrowserActionResult = { ok: true, output: 'done' };
  public error: unknown;
  public closes = 0;
  public closeError: unknown;

  public async act(request: BrowserActionRequest): Promise<BrowserActionResult> {
    this.requests.push(request);
    if (this.error !== undefined) throw this.error;
    return this.result;
  }

  public async close(): Promise<void> {
    this.closes += 1;
    if (this.closeError !== undefined) throw this.closeError;
  }
}

test('Playwright 取消时拒绝本次动作，不启动 CDP 重试', async () => {
  const session = new FakeActionPort();
  session.error = new DOMException('cancelled', 'AbortError');
  const cdp = new FakeActionPort();
  const tool = new BrowserActTool({
    playwrightFactory: () => session,
    cdpFactory: () => cdp as unknown as BrowserSession,
  });
  try {
    await assert.rejects(tool.handle(callOf({ action: 'goto' }), contextOf()), { name: 'AbortError' });
    assert.equal(cdp.requests.length, 0);
  } finally {
    await tool.close();
  }
  assert.equal(session.closes, 1);
});

test('handle：未知 / 缺失动作直接拒绝', async () => {
  const session = new FakeActionPort();
  const tool = new BrowserActTool({ session });
  const missing = await tool.handle(callOf({}), contextOf());
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /未知 browser_act 动作/u);
  const unknown = await tool.handle(callOf({ action: 'teleport' }), contextOf());
  assert.equal(unknown.ok, false);
  assert.match(unknown.error ?? '', /teleport/u);
  assert.equal(session.requests.length, 0);
  await tool.close();
});

test('handle：注入执行体成功时透传全部动作参数', async () => {
  const session = new FakeActionPort();
  const tool = new BrowserActTool({ session });

  const result = await tool.handle(
    callOf({
      action: 'click',
      url: 'https://example.com/',
      selector: '#go',
      text: 'hello',
      key: 'Enter',
      dx: 5,
      dy: 9,
      timeout_ms: 1_234,
    }),
    contextOf(),
  );

  assert.equal(result.ok, true);
  assert.equal(result.output, 'done');
  assert.deepEqual(session.requests[0], {
    kind: 'click',
    url: 'https://example.com/',
    selector: '#go',
    text: 'hello',
    key: 'Enter',
    dx: 5,
    dy: 9,
    timeoutMs: 1_234,
  });
  await tool.close();
});

test('handle：非字符串 / 非数值参数按协议丢弃', async () => {
  const session = new FakeActionPort();
  const tool = new BrowserActTool({ session });
  await tool.handle(
    callOf({ action: 'scroll', url: 42, selector: null, text: {}, key: [], dx: '5', dy: true }),
    contextOf(),
  );
  assert.deepEqual(session.requests[0], { kind: 'scroll' });
  await tool.close();
});

test('handle：执行体返回 ok:false 时映射为工具失败；抛错时收口为失败', async () => {
  const rejecting = new FakeActionPort();
  rejecting.result = { ok: false, output: 'selector 未命中' };
  const rejected = new BrowserActTool({ session: rejecting });
  const softFail = await rejected.handle(callOf({ action: 'click' }), contextOf());
  assert.equal(softFail.ok, false);
  assert.equal(softFail.error, 'selector 未命中');
  await rejected.close();

  const throwing = new FakeActionPort();
  throwing.error = new Error('engine-exploded');
  const thrown = new BrowserActTool({ session: throwing });
  const hardFail = await thrown.handle(callOf({ action: 'goto' }), contextOf());
  assert.equal(hardFail.ok, false);
  assert.match(hardFail.error ?? '', /engine-exploded/u);
  await thrown.close();
});

test('close：并发调用时只关闭一次；关闭后可继续使用注入执行体', async () => {
  const session = new FakeActionPort();
  const tool = new BrowserActTool({ session });

  const first = tool.close();
  const second = tool.close();
  await Promise.all([first, second]);
  assert.equal(session.closes, 0);

  await tool.handle(callOf({ action: 'console' }), contextOf());
  await tool.close();
});

test('run：env=cdp 时直接走 CDP 工厂，不建 Playwright 执行体', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', 'cdp');
  const cdp = new FakeActionPort();
  const playwright = new FakeActionPort();
  let playwrightBuilt = 0;
  const tool = new BrowserActTool({
    cdpFactory: () => cdp as unknown as BrowserSession,
    playwrightFactory: () => {
      playwrightBuilt += 1;
      return playwright;
    },
  });

  const result = await tool.handle(callOf({ action: 'goto', url: 'data:text/html,x' }), contextOf());
  assert.equal(result.ok, true);
  assert.equal(playwrightBuilt, 0);
  assert.equal(cdp.requests.length, 1);
  await tool.close();
  assert.equal(cdp.closes, 1);
});

test('run：Playwright 启动失败回退 CDP，并记住降级不再撞 Playwright', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwright = new FakeActionPort();
  playwright.error = new Error('launch-crashed');
  const cdp = new FakeActionPort();
  let playwrightBuilt = 0;
  const tool = new BrowserActTool({
    playwrightFactory: () => {
      playwrightBuilt += 1;
      return playwright;
    },
    cdpFactory: () => cdp as unknown as BrowserSession,
  });

  const first = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(first.ok, true);
  assert.equal(playwrightBuilt, 1);
  assert.equal(playwright.closes, 1);
  assert.equal(cdp.requests.length, 1);

  const second = await tool.handle(callOf({ action: 'network' }), contextOf());
  assert.equal(second.ok, true);
  assert.equal(playwrightBuilt, 1);
  assert.equal(cdp.requests.length, 2);
  await tool.close();
  assert.equal(cdp.closes, 1);
});

test('run：回退后的 CDP 也失败时向上抛出并收口为失败', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwright = new FakeActionPort();
  playwright.error = new Error('launch-crashed');
  const cdp = new FakeActionPort();
  cdp.error = new Error('cdp-down');
  const tool = new BrowserActTool({
    playwrightFactory: () => playwright,
    cdpFactory: () => cdp as unknown as BrowserSession,
  });

  const result = await tool.handle(callOf({ action: 'goto', url: 'data:text/html,x' }), contextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /cdp-down/u);
  await tool.close();
});

test('run：注入执行体抛错时不回退（调用方明确指定引擎）', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const session = new FakeActionPort();
  session.error = new Error('injected-boom');
  const cdp = new FakeActionPort();
  const tool = new BrowserActTool({
    session,
    cdpFactory: () => cdp as unknown as BrowserSession,
  });
  const result = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /injected-boom/u);
  assert.equal(cdp.requests.length, 0);
  await tool.close();
});

test('cdpPort：缺省 BrowserSession 按 limits/ssrf 构造（env=cdp）', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', 'cdp');
  const act = vi.spyOn(BrowserSession.prototype, 'act').mockRejectedValue(new Error('cdp-unavailable'));
  vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const tool = new BrowserActTool({
    limits: limitsOf(1_000),
    chromiumSandbox: true,
    ssrf: { allowPrivate: true },
  });
  const result = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /cdp-unavailable/u);
  assert.equal(act.mock.calls.length, 1);
  await tool.close();
});

test('cdpPort：无 limits/ssrf 时按空选项构造 BrowserSession（env=cdp）', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', 'cdp');
  const act = vi.spyOn(BrowserSession.prototype, 'act').mockRejectedValue(new Error('cdp-empty'));
  vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const tool = new BrowserActTool({});
  const result = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /cdp-empty/u);
  assert.equal(act.mock.calls.length, 1);
  await tool.close();
});

test('actionPort：缺省 Playwright 执行体按 limits/ssrf 构造，启动失败回退 CDP', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwrightAct = vi
    .spyOn(PlaywrightBrowserSession.prototype, 'act')
    .mockRejectedValue(new Error('launch-crashed'));
  vi.spyOn(PlaywrightBrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const cdp = new FakeActionPort();
  const tool = new BrowserActTool({
    limits: limitsOf(1_000),
    ssrf: { allowPrivate: true },
    browserExecutablePath: '/fake/chrome',
    cdpFactory: () => cdp as unknown as BrowserSession,
  });

  const result = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(result.ok, true);
  assert.equal(playwrightAct.mock.calls.length, 1);
  assert.equal(cdp.requests.length, 1);
  await tool.close();
});

test('actionPort：无 limits/ssrf 时按空选项构造 Playwright，失败再由缺省 CDP 构造', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwrightAct = vi
    .spyOn(PlaywrightBrowserSession.prototype, 'act')
    .mockRejectedValue(new Error('launch-crashed'));
  vi.spyOn(PlaywrightBrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const cdpAct = vi.spyOn(BrowserSession.prototype, 'act').mockRejectedValue(new Error('cdp-down'));
  vi.spyOn(BrowserSession.prototype, 'close').mockResolvedValue(undefined);
  const tool = new BrowserActTool({});

  const result = await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /cdp-down/u);
  assert.equal(playwrightAct.mock.calls.length, 1);
  assert.equal(cdpAct.mock.calls.length, 1);
  await tool.close();
});

test('空闲关闭：到期关闭自建执行体，下一次动作重新懒建', async () => {
  const first = new FakeActionPort();
  const second = new FakeActionPort();
  let built = 0;
  const tool = new BrowserActTool({
    idleCloseMs: 10,
    playwrightFactory: () => {
      built += 1;
      return built === 1 ? first : second;
    },
    cdpFactory: () => new FakeActionPort() as unknown as BrowserSession,
  });

  await tool.handle(callOf({ action: 'console' }), contextOf());
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 40);
  });
  assert.equal(first.closes, 1);

  await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(built, 2);
  await tool.close();
  assert.equal(second.closes, 1);
});

test('空闲关闭：注入执行体不挂定时器；缺省 idleCloseMs 走 limits', async () => {
  const injected = new FakeActionPort();
  const injectedTool = new BrowserActTool({ session: injected, idleCloseMs: 1 });
  await injectedTool.handle(callOf({ action: 'console' }), contextOf());
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 30);
  });
  assert.equal(injected.closes, 0);
  await injectedTool.close();

  const limited = new FakeActionPort();
  const limitedTool = new BrowserActTool({
    playwrightFactory: () => limited,
    limits: limitsOf(10),
  });
  await limitedTool.handle(callOf({ action: 'console' }), contextOf());
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 40);
  });
  assert.equal(limited.closes, 1);
});

test('空闲关闭：无任何 idle 配置时使用缺省值，close 可清除定时器', async () => {
  const port = new FakeActionPort();
  let opened = 0;
  const tool = new BrowserActTool({ playwrightFactory: () => { opened++; return port; } });
  await tool.handle(callOf({ action: 'console' }), contextOf());
  await tool.handle(callOf({ action: 'console' }), contextOf());
  assert.equal(opened, 1);
  assert.equal(port.requests.length, 2);
  await tool.close();
  assert.equal(port.closes, 1);
});

test('空闲关闭：执行体关闭失败被记录而不产生未处理拒绝', async () => {
  const failing = new FakeActionPort();
  failing.closeError = new Error('close-boom');
  const tool = new BrowserActTool({
    idleCloseMs: 5,
    playwrightFactory: () => failing,
    cdpFactory: () => new FakeActionPort() as unknown as BrowserSession,
  });
  await tool.handle(callOf({ action: 'console' }), contextOf());
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 30);
  });
  assert.equal(failing.closes, 1);
  await tool.close();
});

test('close：同时关闭 Playwright 与 CDP 执行体', async () => {
  vi.stubEnv('ATTESTKERN_BROWSER_ENGINE', '');
  const playwright = new FakeActionPort();
  playwright.error = new Error('launch-crashed');
  const cdp = new FakeActionPort();
  const tool = new BrowserActTool({
    playwrightFactory: () => playwright,
    cdpFactory: () => cdp as unknown as BrowserSession,
  });
  await tool.handle(callOf({ action: 'console' }), contextOf());
  await tool.close();
  assert.equal(playwright.closes, 1);
  assert.equal(cdp.closes, 1);
});
