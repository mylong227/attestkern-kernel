/**
 * Wave3 / entries：`codeSandboxWorker.ts`（代码沙箱 Worker 入口）的可测化判据。
 *
 * 判据口径：不 spawn 真实 worker_threads——用 `EventEmitter + postMessage 捕获` 的假
 * MessagePort 调用 `new CodeSandboxWorker(port).start(code)`，驱动 call/result 与 done；
 * 程序体在真实 `node:vm` 隔离上下文里执行（不是 mock），因此越权逃逸、日志截断、
 * 实参归整都按生产路径走。
 *
 * 临时目录本档不需要（程序体全在内存里跑）；如需落盘沿用 `attestkern-cov-i-` 前缀。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test, vi } from 'vitest';

import { CodeSandboxWorker } from '../../../../src/kernel/adapters/tool/code/codeSandboxWorker.ts';
import type { HostReply } from '../../../../src/kernel/adapters/tool/code/codeSandboxWorker/hostReply.ts';
import type { SandboxToHost } from '../../../../src/kernel/adapters/tool/code/codeSandboxWorker/sandboxToHost.ts';

/** 每个沙箱持有独立的消息端口。 */
interface FakePort extends EventEmitter {
  readonly messages: SandboxToHost[];
  postMessage(message: unknown): void;
}

const mockState = vi.hoisted(() => ({
  parentPort: null as FakePort | null,
  workerData: undefined as unknown,
}));

// 入口守卫 `if (parentPort !== null)` 只能在 worker 线程里为真；假模块让它在进程内可测。
vi.mock('node:worker_threads', () => ({
  get parentPort() {
    return mockState.parentPort;
  },
  get workerData() {
    return mockState.workerData;
  },
}));

/** `done` 帧（从联合类型里取，避免测试自造重复类型）。 */
type DoneMessage = Extract<SandboxToHost, { readonly kind: 'done' }>;

/** 假端口的观测面。 */
interface Harness {
  readonly port: FakePort;
  readonly messages: SandboxToHost[];
  readonly done: Promise<DoneMessage>;
  reply(reply: HostReply): void;
}

const harnessOf = (): Harness => {
  const emitter = new EventEmitter();
  const messages: SandboxToHost[] = [];
  let settleDone: ((message: DoneMessage) => void) | undefined;
  const done = new Promise<DoneMessage>((resolve) => {
    settleDone = resolve;
  });
  const port = Object.assign(emitter, {
    messages,
    postMessage(message: unknown): void {
      const typed = message as SandboxToHost;
      messages.push(typed);
      if (typed.kind === 'done') settleDone?.(typed);
    },
  });
  return {
    port,
    messages,
    done,
    reply: (message: HostReply): void => {
      emitter.emit('message', message);
    },
  };
};

/** 截断标记（与 `CodeSandboxWorker.truncated()` 同文，前置换行）。 */
const OUTPUT_TRUNCATED_MARKER = '\n…[输出已截断]';

/** 单行截断标记。 */
const LINE_TRUNCATED_MARKER = '…[单行截断]';

/**
 * 跨 realm 归一：程序体在 vm 上下文里创建的对象，其 `Object.prototype` 属于该 realm，
 * `assert.deepEqual`（strict）会因原型不同报「结构相同但非同一引用」。`structuredClone`
 * 按结构化克隆重建宿主 realm 对象，只影响断言表示，不影响被测行为。
 */
const hostify = <T>(value: T): T => structuredClone(value);

const startWith = (code: string): Harness => {
  const harness = harnessOf();
  new CodeSandboxWorker(harness.port).start(code);
  return harness;
};

const waitFor = async (predicate: () => boolean): Promise<void> => {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待沙箱回执超时');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
};

const callsOf = (harness: Harness): Extract<SandboxToHost, { readonly kind: 'call' }>[] =>
  harness.messages.filter(
    (message): message is Extract<SandboxToHost, { readonly kind: 'call' }> =>
      message.kind === 'call',
  );

const logsOf = (harness: Harness): string[] =>
  harness.messages
    .filter((message): message is Extract<SandboxToHost, { readonly kind: 'log' }> =>
      message.kind === 'log',
    )
    .map((message) => message.text);

test('start：log + 返回值 → 日志帧逐条上报，done 带「日志 + 返回值」', async () => {
  const harness = startWith(`log('hello'); return 42;`);
  const done = await harness.done;
  assert.deepEqual(logsOf(harness), ['hello']);
  assert.deepEqual(done, { kind: 'done', ok: true, output: 'hello\n42' });
});

test('start：空程序体返回 undefined → done ok 且输出为空串', async () => {
  const done = await startWith('').done;
  assert.deepEqual(done, { kind: 'done', ok: true, output: '' });
});

test('console.* 全部改走 log；textOf 覆盖 string/undefined/null/number/boolean/bigint', async () => {
  const harness = startWith(`
    console.log('s');
    console.info(undefined);
    console.warn(null);
    console.error(0);
    console.log(false);
    console.log(10n);
  `);
  const done = await harness.done;
  assert.deepEqual(logsOf(harness), ['s', 'undefined', 'null', '0', 'false', '10']);
  assert.deepEqual(done, {
    kind: 'done',
    ok: true,
    output: 's\nundefined\nnull\n0\nfalse\n10',
  });
});

test('textOf：对象走 JSON；JSON 不可序列化（循环/函数/Symbol）退回 String', async () => {
  const harness = startWith(`
    console.log({ a: 1 });
    console.log([1, 'two']);
    const circular = {}; circular.self = circular;
    console.log(circular);
    console.log(() => 1);
    console.log(Symbol('sig'));
  `);
  await harness.done;
  const logs = logsOf(harness);
  assert.deepEqual(logs[0], '{"a":1}');
  assert.deepEqual(logs[1], '[1,"two"]');
  assert.deepEqual(logs[2], '[object Object]');
  assert.match(String(logs[3]), /=> 1/u);
  assert.deepEqual(logs[4], 'Symbol(sig)');
});

test('appendLog：单行超 MAX_LINE_CHARS 截断并留标记；帧里也是截断后的文本', async () => {
  const longLine = 'x'.repeat(CodeSandboxWorker.MAX_LINE_CHARS + 128);
  const harness = startWith(`log('${longLine}');`);
  await harness.done;
  const line = logsOf(harness)[0] ?? '';
  assert.equal(line.length, CodeSandboxWorker.MAX_LINE_CHARS + LINE_TRUNCATED_MARKER.length);
  assert.ok(line.endsWith(LINE_TRUNCATED_MARKER));
});

test('appendLog：累计预算超限时丢最早的行，输出保留尾部', async () => {
  const harness = startWith(`
    for (let i = 0; i < 40; i += 1) log(String(i).padStart(4, '0') + 'x'.repeat(7996));
    return 'tail';
  `);
  const done = await harness.done;
  assert.equal(done.ok, true);
  assert.ok(!done.output.includes('0000'), '最早的行应被预算挤掉');
  assert.ok(done.output.includes('0039'), '最后一行必须保留');
  assert.ok(done.output.endsWith('tail'));
  assert.ok(
    done.output.length <= CodeSandboxWorker.MAX_OUTPUT_CHARS + OUTPUT_TRUNCATED_MARKER.length,
  );
});

test('renderOutput：返回值本身超 MAX_OUTPUT_CHARS → 截断并追加尾部标记', async () => {
  const done = await startWith(`return 'y'.repeat(${CodeSandboxWorker.MAX_OUTPUT_CHARS + 1024});`)
    .done;
  assert.equal(done.ok, true);
  assert.ok(done.output.endsWith(OUTPUT_TRUNCATED_MARKER));
  assert.equal(
    done.output.length,
    CodeSandboxWorker.MAX_OUTPUT_CHARS + OUTPUT_TRUNCATED_MARKER.length,
  );
});

test('call：按 seq 发帧、按 result 回执；多个调用串行编号', async () => {
  const harness = startWith(`
    const first = await call('tool.echo', { text: 'hi' });
    log(first);
    const second = await call('tool.echo', { text: 'bye' });
    return second;
  `);
  await waitFor(() => callsOf(harness).length === 1);
  const [first] = callsOf(harness);
  assert.deepEqual(hostify(first), {
    kind: 'call',
    seq: 0,
    name: 'tool.echo',
    args: { text: 'hi' },
  });
  harness.reply({ kind: 'result', seq: 0, ok: true, output: 'pong' });
  await waitFor(() => callsOf(harness).length === 2);
  const second = callsOf(harness)[1];
  assert.deepEqual(hostify(second), {
    kind: 'call',
    seq: 1,
    name: 'tool.echo',
    args: { text: 'bye' },
  });
  harness.reply({ kind: 'result', seq: 1, ok: true, output: 'final' });
  const done = await harness.done;
  assert.deepEqual(done, { kind: 'done', ok: true, output: 'pong\nfinal' });
});

test('argsOf：数组/原始值/undefined 一律归整成空对象，普通对象原样透传', async () => {
  const harness = startWith(`
    for (const value of [[1, 2], 'text', 3, undefined, null, { ok: true }]) {
      await call('tool.probe', value);
    }
    return 'done';
  `);
  for (let seq = 0; seq < 6; seq += 1) {
    await waitFor(() => callsOf(harness).length === seq + 1);
    harness.reply({ kind: 'result', seq, ok: true, output: '' });
  }
  await harness.done;
  assert.deepEqual(
    hostify(callsOf(harness).map((call) => call.args)),
    [{}, {}, {}, {}, {}, { ok: true }],
  );
});

test('call：宿主回 ok:false + error → 程序体拿到上下文 Error，done 带回错误原因', async () => {
  const harness = startWith(`
    try {
      await call('tool.deny');
    } catch (error) {
      log('caught:' + String(error));
      throw error;
    }
  `);
  await waitFor(() => callsOf(harness).length === 1);
  harness.reply({ kind: 'result', seq: 0, ok: false, error: 'DENIED: 无权限' });
  const done = await harness.done;
  assert.equal(done.ok, false);
  assert.ok(done.output.includes('DENIED: 无权限'));
  assert.ok(done.output.includes('caught:Error: DENIED: 无权限'));
});

test('call：宿主回 ok:false 且无 error → 兜底文案「工具调用失败」', async () => {
  const harness = startWith(`await call('tool.deny');`);
  await waitFor(() => callsOf(harness).length === 1);
  harness.reply({ kind: 'result', seq: 0, ok: false });
  const done = await harness.done;
  assert.equal(done.ok, false);
  assert.ok(done.output.includes('工具调用失败'));
});

test('message：非 result 回执与未知 seq 都忽略，不结束程序体', async () => {
  const harness = startWith(`
    const value = await call('tool.echo');
    return value;
  `);
  await waitFor(() => callsOf(harness).length === 1);
  harness.reply({ kind: 'result', seq: 99, ok: true, output: 'stray' });
  (harness.port as unknown as EventEmitter).emit('message', { kind: 'log', text: 'ignored' });
  harness.reply({ kind: 'result', seq: 0, ok: true, output: 'served' });
  const done = await harness.done;
  assert.deepEqual(done, { kind: 'done', ok: true, output: 'served' });
});

test('程序体抛宿主 SyntaxError（宿主 realm）→ done ok:false 且带 stack', async () => {
  const done = await startWith(`return (;`).done;
  assert.equal(done.ok, false);
  assert.ok(done.output.includes('SyntaxError'));
});

test('并行沙箱可以复用同一序号，完成后只解除各自监听', async () => {
  const first = startWith("return await call('echo');");
  const second = startWith("return await call('echo');");
  await waitFor(() => callsOf(first).length === 1 && callsOf(second).length === 1);
  second.reply({ kind: 'result', seq: 0, ok: true, output: 'second' });
  assert.deepEqual(await second.done, { kind: 'done', ok: true, output: 'second' });
  assert.equal(second.port.listenerCount('message'), 0);
  assert.equal(first.port.listenerCount('message'), 1);
  first.reply({ kind: 'result', seq: 0, ok: true, output: 'first' });
  assert.deepEqual(await first.done, { kind: 'done', ok: true, output: 'first' });
  assert.equal(first.port.listenerCount('message'), 0);
});

test('未捕获的宿主错误（log 桥抛错）→ done ok:false 且带宿主 stack', async () => {
  const harness = harnessOf();
  const original = harness.port.postMessage;
  let faulted = false;
  harness.port.postMessage = (
    message: unknown,
  ): void => {
    if ((message as { kind?: string }).kind === 'log' && !faulted) {
      faulted = true;
      throw new Error('HOST_BRIDGE_FAULT');
    }
    original(message);
  };
  new CodeSandboxWorker(harness.port).start(`log('boom'); return 'unreachable';`);
  const done = await harness.done;
  assert.equal(done.ok, false);
  assert.equal(harness.port.listenerCount('message'), 0);
  assert.ok(done.output.includes('HOST_BRIDGE_FAULT'));
  assert.ok(done.output.includes('codeSandboxWorker'), '应有宿主 stack 帧');
});

test('程序体 throw 非 Error（字符串/对象）→ done ok:false 用 String(...) 呈现', async () => {
  const plain = await startWith(`throw 'plain-failure';`).done;
  assert.equal(plain.ok, false);
  assert.deepEqual(plain.output, 'plain-failure');
  const object = await startWith(`throw { code: 42 };`).done;
  assert.equal(object.ok, false);
  assert.deepEqual(object.output, '[object Object]');
});

test('返回值归一：对象走 JSON、数字转字符串、undefined 输出空', async () => {
  const object = await startWith(`return { answer: 42 };`).done;
  assert.deepEqual(object, { kind: 'done', ok: true, output: '{"answer":42}' });
  const number = await startWith(`return 7;`).done;
  assert.deepEqual(number, { kind: 'done', ok: true, output: '7' });
  const undefinedValue = await startWith(`return undefined;`).done;
  assert.deepEqual(undefinedValue, { kind: 'done', ok: true, output: '' });
});

test('沙箱边界：program body 拿不到 process/require（vm 上下文只暴露 call/log/console）', async () => {
  const harness = startWith(`
    log(typeof process);
    log(typeof require);
    log(typeof globalThis.__bridge);
  `);
  const done = await harness.done;
  assert.deepEqual(logsOf(harness), ['undefined', 'undefined', 'undefined']);
  assert.deepEqual(done, {
    kind: 'done',
    ok: true,
    output: 'undefined\nundefined\nundefined',
  });
});

test('call：宿主回 ok:true 但没带 output → 以空串 resolve', async () => {
  const harness = startWith(`const value = await call('tool.empty'); return value;`);
  await waitFor(() => callsOf(harness).length === 1);
  harness.reply({ kind: 'result', seq: 0, ok: true });
  const done = await harness.done;
  assert.deepEqual(done, { kind: 'done', ok: true, output: '' });
});

test('入口守卫：parentPort 非空（真 worker 线程）时用 workerData.code 启动沙箱', async () => {
  const harness = harnessOf();
  mockState.parentPort = harness.port;
  mockState.workerData = { code: `log('worker'); return 2;` };
  try {
    vi.resetModules();
    await import('../../../../src/kernel/adapters/tool/code/codeSandboxWorker.ts');
  } finally {
    mockState.parentPort = null;
  }
  assert.deepEqual(await harness.done, { kind: 'done', ok: true, output: 'worker\n2' });
});

test('入口守卫：workerData 缺失时按空程序体执行（String(undefined ?? "")）', async () => {
  const harness = harnessOf();
  mockState.parentPort = harness.port;
  mockState.workerData = null;
  try {
    vi.resetModules();
    await import('../../../../src/kernel/adapters/tool/code/codeSandboxWorker.ts');
  } finally {
    mockState.parentPort = null;
  }
  assert.deepEqual(await harness.done, { kind: 'done', ok: true, output: '' });
});

test('未捕获的宿主 Error 无 stack 时退回 message（error.stack ?? error.message）', async () => {
  const harness = harnessOf();
  const portFace = harness.port;
  const original = portFace.postMessage;
  let faulted = false;
  portFace.postMessage = (message: unknown): void => {
    if ((message as { kind?: string }).kind === 'log' && !faulted) {
      faulted = true;
      const failure = new Error('NO_STACK');
      delete (failure as { stack?: string }).stack;
      throw failure;
    }
    original(message);
  };
  new CodeSandboxWorker(harness.port).start(`log('boom');`);
  assert.deepEqual(await harness.done, { kind: 'done', ok: false, output: 'boom\nNO_STACK' });
});

test('常量：日志/单行/输出三档预算与生产口径一致', () => {
  assert.equal(CodeSandboxWorker.MAX_LOG_CHARS, 256 * 1024);
  assert.equal(CodeSandboxWorker.MAX_LINE_CHARS, 8 * 1024);
  assert.equal(CodeSandboxWorker.MAX_OUTPUT_CHARS, 256 * 1024);
});
