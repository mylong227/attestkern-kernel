import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

class Element extends EventTarget {
  public value = '';
  public disabled = false;
  public hidden = false;
  public textContent = '';
  public children: Element[] = [];
  public append(...items: Element[]): void { this.children.push(...items); }
  public replaceChildren(): void { this.children = []; }
  public click(): void { if (!this.disabled) this.dispatchEvent(new Event('click')); }
}

test('R16-4 示例客户端错过末条通知后从快照恢复，旧状态迟到不会覆盖新终态', async () => {
  const run = new Element();
  const messages = new Element();
  const prompt = new Element();
  prompt.value = 'start';
  const controls = new Map([['#run', run], ['#prompt', prompt], ['#messages', messages]]);
  const subscriptions: EventTarget[] = [];
  class Source extends EventTarget {
    public constructor(public readonly url: string) {
      super();
      assert.match(url, /view=snapshot/u);
      subscriptions.push(this);
    }
    public close(): void { this.dispatchEvent(new Event('closed')); }
  }
  const sessionId = 'session';
  const finished = { sessionId, active: false, messages: [{ role: 'assistant', content: 'finished' }] };
  const old = { sessionId, active: true, messages: [{ role: 'user', content: 'old' }] };
  const initial = Promise.withResolvers<Response>();
  let queries = 0;
  let tasks = 0;
  vi.useFakeTimers();
  vi.stubGlobal('document', {
    querySelector: (selector: string) => controls.get(selector) ?? new Element(),
    createElement: () => new Element(),
  });
  vi.stubGlobal('EventSource', Source);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/config') return Response.json({ workbenchUrl: 'http://host.invalid', token: 'test' });
    if (url === '/api/tasks') { tasks++; return Response.json({ sessionId }); }
    assert.match(url, /\/state\?/u);
    if (++queries === 1) return initial.promise;
    if (queries === 3) return Response.json(old);
    return Response.json(finished);
  });
  try {
    const path = '../../examples/web/public/app.js';
    await import(path);
    await vi.advanceTimersByTimeAsync(0);
    run.click();
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(run.disabled, true);
    assert.equal(subscriptions.length, 1);
    subscriptions[0]!.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify({
      sessionId, active: false, replace: true, events: [], pending: [],
    }) }));
    await vi.advanceTimersByTimeAsync(500);
    assert.equal(run.disabled, false);
    initial.resolve(Response.json(old));
    await vi.advanceTimersByTimeAsync(500);
    assert.equal(run.disabled, false);
    assert.equal(messages.children.at(-1)?.children.at(-1)?.textContent, 'finished');
    let closed = 0;
    subscriptions[0]!.addEventListener('closed', () => { closed++; });
    const before = queries;
    subscriptions[0]!.dispatchEvent(new MessageEvent('resync', { data: JSON.stringify({
      sessionId, reason: 'snapshot-too-large', retryable: false,
    }) }));
    await vi.advanceTimersByTimeAsync(100);
    assert.equal(run.disabled, true);
    await vi.advanceTimersByTimeAsync(10_000);
    assert.equal(closed, 1);
    assert.equal(queries, before + 2);
    assert.equal(subscriptions.length, 1);
    assert.equal(run.disabled, false);
    assert.equal(tasks, 1);
  } finally {
    initial.resolve(Response.json(old));
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
