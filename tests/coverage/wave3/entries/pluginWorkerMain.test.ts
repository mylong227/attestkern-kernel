/**
 * Wave3 / entries：`pluginWorkerMain.mjs`（不可信插件执行宿主）的可测化判据。
 *
 * 判据口径：**不 spawn 真实 Worker 进程**——import 模块后构造实例，用
 * `vi.spyOn(process.stdout, 'write')` 捕获协议帧（send/evt/res/cap），用假消息驱动
 * `onMessage`；`run()` 的读循环用假 `process.stdin`（PassThrough）+ stub `process.exit`
 * 覆盖。真实 spawn 出来的「主模块守卫为真」分支不在本档（见文件尾注释）。
 *
 * 临时目录前缀 `attestkern-cov-i-`（本波次统一）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, test, vi } from 'vitest';

/** 插件默认导出面（只声明本档会触碰的字段）。 */
interface PluginFace {
  readonly meta?: { readonly name?: unknown };
  readonly activate?: (context: unknown) => unknown;
  readonly apply?: (context: unknown) => unknown;
  readonly deactivate?: () => unknown;
  readonly effect?: () => unknown;
}

/** 工具注册视图。 */
interface ToolsView {
  list(): readonly unknown[];
  register(definition: unknown, handler: unknown): void;
}

/** `tool.invoke` 结果。 */
interface InvokeResult {
  readonly callId: string;
  readonly ok?: boolean;
  readonly error?: string;
  readonly output?: string;
  readonly [key: string]: unknown;
}

/** SDK v2 上下文。 */
interface V2Context {
  readonly tools: ToolsView;
  call(capability: string, method: string, params?: unknown): Promise<unknown>;
  log(...args: unknown[]): void;
}

/** Legacy apply 上下文。 */
interface LegacyContext {
  readonly services: {
    get(name: string): ToolsView;
    has(name: string): boolean;
    register(): void;
    overwrite(): void;
  };
  onService(): void;
  registerService(): void;
}

/** 入口类实例面（JS 类字段在测试里按结构消费）。 */
interface WorkerInstance {
  readonly session: string;
  ready: boolean;
  activateStarted: boolean;
  readonly handlers: Map<string, unknown>;
  readonly toolHandlers: Map<string, string>;
  plugin: PluginFace | undefined;
  send(message: unknown): void;
  event(method: string, params: unknown): void;
  respond(id: number, ok: boolean, payload: unknown): void;
  installConsole(): void;
  toolsView(): ToolsView;
  contextV2(): V2Context;
  callCapability(capability: string, method: string, params?: unknown): Promise<unknown>;
  contextLegacy(): LegacyContext;
  loadPlugin(): Promise<void>;
  activate(): Promise<void>;
  deactivate(): Promise<void>;
  invoke(params: unknown): Promise<InvokeResult>;
  onMessage(message: unknown): Promise<void>;
  run(): void;
  isMainModule(): boolean;
}

/** 入口模块面。 */
interface WorkerModule {
  readonly PluginWorkerMain: { new (): WorkerInstance; isMainModule(): boolean };
}

/**
 * 与生产同构的帧上限：调小（4096）以便用 5KB 行覆盖「超帧」分支而不搬 1MB 字符串。
 * 模块顶层读取该环境变量，故必须在 import 之前设置；import 完成后立即复位，避免污染同进程其它用例。
 */
const FRAME_LIMIT_BYTES = 4_096;
process.env['ATTESTKERN_PLUGIN_WORKER_MAX_FRAME_BYTES'] = String(FRAME_LIMIT_BYTES);
const MODULE_URL = new URL(
  '../../../../src/kernel/plugin/worker/pluginWorkerMain.mjs',
  import.meta.url,
).href;
const MODULE_PATH = fileURLToPath(MODULE_URL);
const { PluginWorkerMain } = (await import(/* @vite-ignore */ MODULE_URL)) as WorkerModule;
delete process.env['ATTESTKERN_PLUGIN_WORKER_MAX_FRAME_BYTES'];

const tempDirs: string[] = [];

/**
 * `run()` 会注册进程级 fault 监听；测试结束后必须撤掉，否则后续真正的 unhandledRejection
 * 会走进「发 fault 帧 + process.exit(1)」——那时 exit 的 stub 已还原，会直接杀掉测试进程。
 */
const baselineUncaught = new Set(process.listeners('uncaughtException'));
const baselineUnhandled = new Set(process.listeners('unhandledRejection'));

/**
 * 临时插件目录：前缀固定 `attestkern-cov-i-`。
 *
 * 落盘在仓内 `.tmp/`（已 gitignore）而非系统 tmpdir：Windows 用户目录可能含非 ASCII
 * 字符，Vite 的 SSR 动态 import 会把 `file:///.../%E8%8A%AD...` 的百分号编码当字面路径，
 * 导致「模块存在却 load 失败」——那是测试装载器的缺陷，不是 `loadPlugin` 的行为。
 */
const makeTempDir = (): string => {
  const root = join(process.cwd(), '.tmp');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'attestkern-cov-i-'));
  tempDirs.push(dir);
  return dir;
};

const writeModule = (source: string): string => {
  const file = join(makeTempDir(), 'plugin.mjs');
  writeFileSync(file, source, 'utf8');
  return file;
};

/** 读循环里 `void this.onMessage(...)` 的收尾：让出一条宏任务即可。 */
const flush = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 20));

/** `send` 把帧逐行写 stdout；这里把捕获到的行解析回消息。 */
const framesOf = (lines: readonly string[]): Record<string, unknown>[] =>
  lines.map((line) => {
    assert.ok(line.endsWith('\n'), `协议帧必须以换行结尾：${JSON.stringify(line)}`);
    return JSON.parse(line) as Record<string, unknown>;
  });

/** 构造实例 + stdout 捕获（session 走构造入参，环境变量只在构造期间设置）。 */
const setupWorker = (
  session = 'sess-1',
): { readonly worker: WorkerInstance; readonly lines: string[] } => {
  const lines: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as never);
  process.env['ATTESTKERN_PLUGIN_WORKER_SESSION'] = session;
  const worker = new PluginWorkerMain();
  delete process.env['ATTESTKERN_PLUGIN_WORKER_SESSION'];
  return { worker, lines };
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const listener of process.listeners('uncaughtException')) {
    if (!baselineUncaught.has(listener)) process.removeListener('uncaughtException', listener);
  }
  for (const listener of process.listeners('unhandledRejection')) {
    if (!baselineUnhandled.has(listener)) process.removeListener('unhandledRejection', listener);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isMainModule：被 import 时为 false；argv[1] 指向本模块时为 true；空/非字符串为 false', () => {
  const originalArgv1 = process.argv[1];
  try {
    assert.equal(PluginWorkerMain.isMainModule(), false);
    process.argv[1] = MODULE_PATH;
    assert.equal(PluginWorkerMain.isMainModule(), true);
    process.argv[1] = '';
    assert.equal(PluginWorkerMain.isMainModule(), false);
    process.argv[1] = undefined as unknown as string;
    assert.equal(PluginWorkerMain.isMainModule(), false);
  } finally {
    if (originalArgv1 === undefined) process.argv.splice(1, 1);
    else process.argv[1] = originalArgv1;
  }
});

test('send：写一行 NDJSON；超过帧上限整帧丢弃', () => {
  const { worker, lines } = setupWorker();
  worker.send({ kind: 'evt', method: 'x' });
  assert.deepEqual(framesOf(lines), [{ kind: 'evt', method: 'x' }]);
  lines.length = 0;
  worker.send({ kind: 'evt', payload: 'x'.repeat(FRAME_LIMIT_BYTES + 64) });
  assert.deepEqual(lines, []);
});

test('send：stdout 已关闭（write 抛错）时吞掉异常，不影响调用方', () => {
  const { worker, lines } = setupWorker();
  vi.mocked(process.stdout.write).mockImplementationOnce(() => {
    throw new Error('EPIPE');
  });
  assert.doesNotThrow(() => worker.send({ v: 1 }));
  assert.deepEqual(lines, []);
});

test('event/respond：协议信封带 v/session/kind；失败响应折成 INVALID_FRAME', () => {
  const { worker, lines } = setupWorker('sess-evt');
  worker.event('log', { level: 'info' });
  worker.respond(7, true, { ok: true });
  worker.respond(8, false, new Error('bad frame'));
  const [eventFrame, okFrame, failFrame] = framesOf(lines);
  assert.deepEqual(eventFrame, {
    v: 1,
    session: 'sess-evt',
    kind: 'evt',
    method: 'log',
    params: { level: 'info' },
  });
  assert.deepEqual(okFrame, {
    v: 1,
    session: 'sess-evt',
    kind: 'res',
    id: 7,
    ok: true,
    result: { ok: true },
  });
  assert.deepEqual(failFrame, {
    v: 1,
    session: 'sess-evt',
    kind: 'res',
    id: 8,
    ok: false,
    error: { code: 'INVALID_FRAME', message: 'Error: bad frame' },
  });
});

test('installConsole：console.log/info/debug 改走 evt/log，不污染协议 stdout', () => {
  const { worker, lines } = setupWorker('sess-console');
  const saved = { log: console.log, info: console.info, debug: console.debug };
  try {
    worker.installConsole();
    console.log('a', 1);
    console.info('b');
    console.debug({ c: 2 });
  } finally {
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
  }
  const messages = framesOf(lines).map((frame) => frame['params'] as { message: string });
  assert.deepEqual(
    messages.map((params) => params.message),
    ['a 1', 'b', '[object Object]'],
  );
});

test('toolsView：list 为空；register 校验形态并分配 h_N；非法定义直接抛', () => {
  const { worker, lines } = setupWorker();
  const tools = worker.toolsView();
  assert.deepEqual(tools.list(), []);
  assert.throws(() => tools.register({}, () => undefined), /INVALID_TOOL/u);
  assert.throws(() => tools.register({ name: 'echo' }, 'not-fn'), /INVALID_TOOL/u);
  assert.throws(() => tools.register(null, () => undefined), /INVALID_TOOL/u);
  const handler = (): unknown => undefined;
  tools.register({ name: 'echo' }, handler);
  tools.register({ name: 'echo2' }, handler);
  const events = framesOf(lines).map((frame) => frame['params'] as Record<string, unknown>);
  assert.deepEqual(
    events.map((params) => params['handler']),
    ['h_1', 'h_2'],
  );
  assert.deepEqual(events[0]?.['definition'], { name: 'echo' });
  assert.equal(worker.handlers.get('h_1'), handler);
  assert.equal(worker.toolHandlers.get('echo2'), 'h_2');
});

test('contextV2：tools 注册可见；call 走 cap 帧；log 走 evt/log', async () => {
  const { worker, lines } = setupWorker('sess-v2');
  const context = worker.contextV2();
  context.tools.register({ name: 'echo' }, () => undefined);
  context.log('hello', 2);
  const pending = context.call('fs', 'read', { path: 'a.txt' }) as Promise<unknown>;
  const cap = framesOf(lines).find((frame) => frame['kind'] === 'cap');
  assert.deepEqual(cap, {
    v: 1,
    session: 'sess-v2',
    kind: 'cap',
    id: 1,
    capability: 'fs',
    method: 'read',
    params: { path: 'a.txt' },
  });
  await worker.onMessage({ kind: 'capres', id: 1, ok: true, result: { text: 'ok' } });
  assert.deepEqual(await pending, { text: 'ok' });
  const logEvent = framesOf(lines).find((frame) => frame['method'] === 'log' && frame['kind'] === 'evt');
  assert.deepEqual(logEvent?.['params'], { level: 'info', message: 'hello 2' });
});

test('callCapability：params 缺省为 {}；capres 失败折叠；未知 id / 非 capres 忽略', async () => {
  const { worker, lines } = setupWorker();
  const pending = worker.callCapability('fs', 'write');
  const cap = framesOf(lines).find((frame) => frame['kind'] === 'cap');
  assert.deepEqual(cap?.['params'], {});
  await worker.onMessage({ kind: 'capres', id: 99, ok: true, result: 'ignored' });
  await worker.onMessage({ kind: 'evt', id: 1 });
  await worker.onMessage({ kind: 'capres', id: 1, ok: false, error: { message: 'DENIED' } });
  await assert.rejects(() => pending, /DENIED/u);

  const second = worker.callCapability('fs', 'read');
  await worker.onMessage({ kind: 'capres', id: 2, ok: false });
  await assert.rejects(() => second, /UNAUTHORIZED_CAPABILITY/u);
});

test('contextLegacy：port.tools 放行；其余服务/注册/覆盖/onService 一律 CAPABILITY_UNAVAILABLE', () => {
  const { worker, lines } = setupWorker();
  const legacy = worker.contextLegacy();
  const tools = legacy.services.get('port.tools');
  tools.register({ name: 'legacy' }, () => undefined);
  assert.equal(worker.toolHandlers.get('legacy'), 'h_1');
  assert.equal(legacy.services.has('port.tools'), true);
  assert.equal(legacy.services.has('fs'), false);
  assert.throws(() => legacy.services.get('fs'), /CAPABILITY_UNAVAILABLE: fs /u);
  assert.throws(() => legacy.services.register(), /CAPABILITY_UNAVAILABLE/u);
  assert.throws(() => legacy.services.overwrite(), /CAPABILITY_UNAVAILABLE/u);
  assert.throws(() => legacy.onService(), /CAPABILITY_UNAVAILABLE/u);
  assert.throws(() => legacy.registerService(), /CAPABILITY_UNAVAILABLE/u);
  assert.equal(framesOf(lines).length, 1);
});

test('loadPlugin：缺 ATTESTKERN_PLUGIN_ENTRY / 无默认导出 / meta.name 缺失 / 无 activate|apply 都 fail-closed', async () => {
  const { worker } = setupWorker();
  delete process.env['ATTESTKERN_PLUGIN_ENTRY'];
  await assert.rejects(() => worker.loadPlugin(), /SANDBOX_UNAVAILABLE/u);

  process.env['ATTESTKERN_PLUGIN_ENTRY'] = writeModule(`export const notDefault = 1;`);
  await assert.rejects(() => worker.loadPlugin(), /INVALID_TOOL: 默认导出/u);

  process.env['ATTESTKERN_PLUGIN_ENTRY'] = writeModule(`export default {};`);
  await assert.rejects(() => worker.loadPlugin(), /INVALID_TOOL: 默认导出/u);

  process.env['ATTESTKERN_PLUGIN_ENTRY'] = writeModule(`export default { meta: { name: 'demo' } };`);
  await assert.rejects(() => worker.loadPlugin(), /INVALID_TOOL: 插件缺少/u);

  process.env['ATTESTKERN_PLUGIN_ENTRY'] = writeModule(
    `export default { meta: { name: 'demo' }, activate() {} };`,
  );
  await worker.loadPlugin();
  assert.equal(worker.plugin?.meta?.name, 'demo');
  delete process.env['ATTESTKERN_PLUGIN_ENTRY'];
});

test('loadPlugin：import 失败（入口不存在）向上抛出，不吞错', async () => {
  const { worker } = setupWorker();
  process.env['ATTESTKERN_PLUGIN_ENTRY'] = join(makeTempDir(), 'missing.mjs');
  try {
    await assert.rejects(() => worker.loadPlugin());
  } finally {
    delete process.env['ATTESTKERN_PLUGIN_ENTRY'];
  }
});

test('activate：activate() 优先且幂等；无 activate 时走 apply()', async () => {
  const { worker } = setupWorker();
  const calls: string[] = [];
  worker.plugin = {
    meta: { name: 'demo' },
    activate: (context: unknown) => {
      calls.push('activate');
      assert.equal(typeof (context as V2Context).tools.register, 'function');
    },
  };
  await worker.activate();
  await worker.activate();
  assert.deepEqual(calls, ['activate']);
  assert.equal(worker.activateStarted, true);

  const applied: string[] = [];
  worker.activateStarted = false;
  worker.plugin = {
    meta: { name: 'legacy' },
    apply: () => {
      applied.push('apply');
    },
  };
  await worker.activate();
  assert.deepEqual(applied, ['apply']);
});

test('deactivate：deactivate() 优先、其次 effect()、都没有或未加载时静默', async () => {
  const { worker } = setupWorker();
  const calls: string[] = [];
  worker.plugin = {
    deactivate: () => {
      calls.push('deactivate');
    },
    effect: () => {
      calls.push('effect');
    },
  };
  await worker.deactivate();
  assert.deepEqual(calls, ['deactivate']);

  worker.plugin = {
    effect: () => {
      calls.push('effect');
    },
  };
  await worker.deactivate();
  assert.deepEqual(calls, ['deactivate', 'effect']);

  worker.plugin = { meta: { name: 'bare' } };
  await worker.deactivate();
  worker.plugin = undefined;
  await worker.deactivate();
  assert.deepEqual(calls, ['deactivate', 'effect']);
});

test('invoke：未知工具 / 处理器缺失 / 对象结果补 callId / 原始值与 undefined 归一', async () => {
  const { worker } = setupWorker();
  assert.deepEqual(await worker.invoke({ tool: 'nope', callId: 'c-1' }), {
    callId: 'c-1',
    ok: false,
    error: 'INVALID_TOOL: 未知工具',
  });
  assert.deepEqual(await worker.invoke(undefined), {
    callId: '',
    ok: false,
    error: 'INVALID_TOOL: 未知工具',
  });

  const tools = worker.toolsView();
  tools.register({ name: 'echo' }, (call: unknown, context: unknown) => ({
    echoed: (call as { arguments: unknown }).arguments,
    context,
    callId: 'c-9',
  }));
  worker.handlers.delete('h_1');
  assert.deepEqual(await worker.invoke({ tool: 'echo' }), {
    callId: '',
    ok: false,
    error: 'INVALID_TOOL: 处理器缺失',
  });

  tools.register({ name: 'plain' }, () => ({ ok: true }));
  assert.deepEqual(await worker.invoke({ tool: 'plain', callId: 'c-3' }), {
    ok: true,
    callId: 'c-3',
  });

  tools.register({ name: 'number' }, () => 42);
  assert.deepEqual(await worker.invoke({ tool: 'number', callId: 'c-4' }), {
    callId: 'c-4',
    ok: true,
    output: '42',
  });

  tools.register({ name: 'nothing' }, () => undefined);
  assert.deepEqual(await worker.invoke({ tool: 'nothing' }), {
    callId: '',
    ok: true,
    output: '',
  });
});

test('invoke：handler 收到的 call/context 形状（缺省 args/context 有兜底）', async () => {
  const { worker } = setupWorker();
  const seen: unknown[] = [];
  worker.toolsView().register({ name: 'echo' }, (call: unknown, context: unknown) => {
    seen.push({ call, context });
    return 'done';
  });
  await worker.invoke({ tool: 'echo', callId: 'c-1', args: { text: 'hi' }, context: { sessionId: 's' } });
  await worker.invoke({ tool: 'echo' });
  assert.deepEqual(seen, [
    {
      call: { id: 'c-1', name: 'echo', arguments: { text: 'hi' } },
      context: { sessionId: 's' },
    },
    {
      call: { id: '', name: 'echo', arguments: {} },
      context: { sessionId: '', workspaceRoot: '' },
    },
  ]);
});

test('invoke：handler 抛 Error / 非 Error 都折叠成 ok:false 的 error 文本', async () => {
  const { worker } = setupWorker();
  const tools = worker.toolsView();
  tools.register({ name: 'boom' }, () => {
    throw new Error('BOOM');
  });
  tools.register({ name: 'raw' }, () => {
    throw 'raw-failure';
  });
  assert.deepEqual(await worker.invoke({ tool: 'boom', callId: 'c-1' }), {
    callId: 'c-1',
    ok: false,
    error: 'BOOM',
  });
  assert.deepEqual(await worker.invoke({ tool: 'raw', callId: 'c-2' }), {
    callId: 'c-2',
    ok: false,
    error: 'raw-failure',
  });
});

test('onMessage(hello)：版本/会话不匹配抛 VERSION_MISMATCH；匹配则加载插件并发 ready', async () => {
  const { worker, lines } = setupWorker('sess-hello');
  await assert.rejects(
    () => worker.onMessage({ kind: 'hello', v: 2, session: 'sess-hello', nonce: 'n' }),
    /VERSION_MISMATCH/u,
  );
  await assert.rejects(
    () => worker.onMessage({ kind: 'hello', v: 1, session: 'other', nonce: 'n' }),
    /VERSION_MISMATCH/u,
  );

  process.env['ATTESTKERN_PLUGIN_ENTRY'] = writeModule(
    `export default { meta: { name: 'hello' }, activate() {} };`,
  );
  try {
    await worker.onMessage({ kind: 'hello', v: 1, session: 'sess-hello', nonce: 'n-1' });
  } finally {
    delete process.env['ATTESTKERN_PLUGIN_ENTRY'];
  }
  assert.equal(worker.ready, true);
  const ready = framesOf(lines).find((frame) => frame['method'] === 'ready');
  assert.equal((ready?.['params'] as Record<string, unknown>)['nonce'], 'n-1');
  assert.equal((ready?.['params'] as Record<string, unknown>)['pid'], process.pid);
  assert.equal((ready?.['params'] as Record<string, unknown>)['sdk'], '1');
});

test('onMessage：非 hello/capres/req 的消息静默丢弃', async () => {
  const { worker, lines } = setupWorker();
  await worker.onMessage({ kind: 'evt', method: 'x' });
  await worker.onMessage(undefined);
  await worker.onMessage(null);
  assert.deepEqual(lines, []);
});

test('onMessage(req)：activate/deactivate/tool.invoke/tool.cancel/health.ping 各自回 res', async () => {
  const { worker, lines } = setupWorker('sess-req');
  const calls: string[] = [];
  worker.plugin = {
    meta: { name: 'req' },
    activate: () => {
      calls.push('activate');
    },
    deactivate: () => {
      calls.push('deactivate');
    },
  };
  worker.toolsView().register({ name: 'echo' }, () => 'pong');

  await worker.onMessage({ kind: 'req', id: 1, method: 'plugin.activate' });
  await worker.onMessage({ kind: 'req', id: 2, method: 'plugin.deactivate' });
  await worker.onMessage({
    kind: 'req',
    id: 3,
    method: 'tool.invoke',
    params: { tool: 'echo', callId: 'c-1' },
  });
  await worker.onMessage({ kind: 'req', id: 4, method: 'tool.cancel' });
  worker.ready = true;
  await worker.onMessage({ kind: 'req', id: 5, method: 'health.ping' });

  assert.deepEqual(calls, ['activate', 'deactivate']);
  const responses = framesOf(lines).filter((frame) => frame['kind'] === 'res');
  assert.equal(responses.length, 5);
  assert.deepEqual(responses[0]?.['result'], { ok: true });
  assert.deepEqual((responses[2]?.['result'] as InvokeResult).output, 'pong');
  assert.deepEqual(responses[3]?.['result'], { cancelled: true });
  const health = responses[4]?.['result'] as Record<string, unknown>;
  assert.equal(health['ready'], true);
  assert.equal(health['pid'], process.pid);
});

test('onMessage(req)：未知方法回 UNSUPPORTED_METHOD；处理中抛错折叠成 ok:false', async () => {
  const { worker, lines } = setupWorker();
  await worker.onMessage({ kind: 'req', id: 1, method: 'plugin.unknown' });
  const unsupported = framesOf(lines)[0];
  assert.equal((unsupported?.['error'] as Record<string, unknown>)['message'], 'UNSUPPORTED_METHOD: plugin.unknown');
  assert.equal(unsupported?.['ok'], false);

  worker.plugin = {
    meta: { name: 'throws' },
    activate: () => {
      throw new Error('ACTIVATE_FAILED');
    },
  };
  await worker.onMessage({ kind: 'req', id: 2, method: 'plugin.activate' });
  const failed = framesOf(lines)[1];
  assert.equal((failed?.['error'] as Record<string, unknown>)['message'], 'ACTIVATE_FAILED');
});

test('onMessage(req)：处理中抛非 Error → catch 用 String(...) 折叠成 ok:false', async () => {
  const { worker, lines } = setupWorker();
  worker.plugin = {
    meta: { name: 'throws-raw' },
    activate: () => {
      throw 'raw-activate-failure';
    },
  };
  await worker.onMessage({ kind: 'req', id: 1, method: 'plugin.activate' });
  const failed = framesOf(lines)[0];
  assert.equal((failed?.['error'] as Record<string, unknown>)['message'], 'raw-activate-failure');
});

test('invoke：handler 元数据缺 name 时 call.name 归一为空串（防御分支）', async () => {
  const { worker } = setupWorker();
  const seen: unknown[] = [];
  worker.handlers.set('h-x', (call: unknown): string => {
    seen.push(call);
    return 'ok';
  });
  worker.toolHandlers.set(undefined as unknown as string, 'h-x');
  assert.deepEqual(await worker.invoke({}), { callId: '', ok: true, output: 'ok' });
  assert.deepEqual(seen, [{ id: '', name: '', arguments: {} }]);
});

test('run()：超帧行 → exit(3)；非法 JSON → exit(4)；合法行驱动 onMessage；close → exit(0)', async () => {
  const { worker, lines } = setupWorker('sess-run');
  const fakeStdin = new PassThrough();
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => fakeStdin });
  const exitCodes: (number | undefined)[] = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCodes.push(code);
    return undefined as never;
  }) as never);
  const savedConsole = { log: console.log, info: console.info, debug: console.debug };
  try {
    worker.run();
    fakeStdin.write(`${'x'.repeat(FRAME_LIMIT_BYTES + 64)}\n`);
    await flush();
    fakeStdin.write('not-json\n');
    await flush();
    fakeStdin.write(
      `${JSON.stringify({ v: 1, session: 'sess-run', kind: 'req', id: 42, method: 'health.ping' })}\n`,
    );
    await flush();
    fakeStdin.end();
    await flush();
  } finally {
    console.log = savedConsole.log;
    console.info = savedConsole.info;
    console.debug = savedConsole.debug;
    if (stdinDescriptor !== undefined) Object.defineProperty(process, 'stdin', stdinDescriptor);
  }
  // 超帧行同时触发 exit(3) 与「解析失败 exit(4)」（stub 后的 exit 不终止），故按顺序断言。
  assert.deepEqual(exitCodes.slice(0, 2), [3, 4]);
  assert.deepEqual(exitCodes.at(-1), 0);
  const response = framesOf(lines).find((frame) => frame['kind'] === 'res');
  assert.equal(response?.['id'], 42);
  assert.equal((response?.['result'] as Record<string, unknown>)['pid'], process.pid);
});

test('run()：uncaughtException / unhandledRejection 都发 fault 帧后 exit(1)', async () => {
  const { worker, lines } = setupWorker();
  const fakeStdin = new PassThrough();
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => fakeStdin });
  const exitCodes: (number | undefined)[] = [];
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCodes.push(code);
    return undefined as never;
  }) as never);
  const savedConsole = { log: console.log, info: console.info, debug: console.debug };
  const beforeUncaught = process.listeners('uncaughtException');
  const beforeUnhandled = process.listeners('unhandledRejection');
  try {
    worker.run();
    const addedUncaught = process
      .listeners('uncaughtException')
      .filter((listener) => !beforeUncaught.includes(listener));
    const addedUnhandled = process
      .listeners('unhandledRejection')
      .filter((listener) => !beforeUnhandled.includes(listener));
    assert.equal(addedUncaught.length, 1);
    assert.equal(addedUnhandled.length, 1);
    (addedUncaught[0] as (error: Error) => void)(new Error('CRASH'));
    (addedUnhandled[0] as (reason: string) => void)('rejected-text');
    fakeStdin.end();
    await flush();
  } finally {
    console.log = savedConsole.log;
    console.info = savedConsole.info;
    console.debug = savedConsole.debug;
    for (const listener of process.listeners('uncaughtException')) {
      if (!beforeUncaught.includes(listener)) process.removeListener('uncaughtException', listener);
    }
    for (const listener of process.listeners('unhandledRejection')) {
      if (!beforeUnhandled.includes(listener)) process.removeListener('unhandledRejection', listener);
    }
    if (stdinDescriptor !== undefined) Object.defineProperty(process, 'stdin', stdinDescriptor);
  }
  const faults = framesOf(lines).filter((frame) => frame['method'] === 'fault');
  assert.equal(faults.length, 2);
  assert.deepEqual(faults[0]?.['params'], { code: 'WORKER_CRASHED', message: 'CRASH' });
  assert.deepEqual(faults[1]?.['params'], { code: 'WORKER_CRASHED', message: 'rejected-text' });
  assert.deepEqual(exitCodes, [1, 1, 0]);
});

test('session：构造期读环境变量，缺省为空串', () => {
  const { worker } = setupWorker('sess-x');
  assert.equal(worker.session, 'sess-x');
  delete process.env['ATTESTKERN_PLUGIN_WORKER_SESSION'];
  const fresh = new PluginWorkerMain();
  assert.equal(fresh.session, '');
});

test('send：本文件把帧上限调成 4096（生产默认值由 pluginWorkerMain.main.test.ts 锁定）', () => {
  assert.equal(FRAME_LIMIT_BYTES, 4_096);
});

/**
 * 仍不可达（本档口径）：
 * - `isMainModule()` 的 `catch` 分支（274-275）：`pathToFileURL` 对任意字符串路径都不抛错
 *   （含 `\0`），属防御性分支，只能在 Node 内部行为变化时触发。
 * - 模块底部守卫的**真分支**由同目录 `pluginWorkerMain.main.test.ts` 覆盖（import 前把
 *   `process.argv[1]` 指向入口 + 假 stdin + stub exit），本文件只覆盖假分支。
 */
