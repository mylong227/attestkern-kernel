/**
 * Wave3 / entries：`pluginWorkerMain.mjs` 的**主模块守卫为真**分支。
 *
 * 只有 `process.argv[1]` 恰等于本模块 URL 时，入口末尾的 `new PluginWorkerMain().run()` 才执行。
 * 这个分支只发生在父进程 spawn 出来的入口进程里，本档用「import 前把 argv[1] 指向入口 +
 * 把 `process.stdin` 换成 PassThrough + stub `process.exit`」在进程内复现，避免真 spawn：
 * - import 时守卫为真 → `run()` 装上读循环；
 * - `stdin` 关闭 → `rl.on('close')` → `exit(0)`（stub 捕获，不真退进程）。
 *
 * 独立成文件的原因：模块只在**首次 import** 时求值守卫，与 `pluginWorkerMain.test.ts`
 * （守卫为假）不能共享模块实例。
 */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, test, vi } from 'vitest';

/** 入口模块面。 */
interface WorkerModule {
  readonly PluginWorkerMain: {
    new (): { readonly session: string; send(message: unknown): void };
    isMainModule(): boolean;
  };
}

const MODULE_URL = new URL(
  '../../../../src/kernel/plugin/worker/pluginWorkerMain.mjs',
  import.meta.url,
).href;
const MODULE_PATH = fileURLToPath(MODULE_URL);

const fakeStdin = new PassThrough();
const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
const savedConsole = { log: console.log, info: console.info, debug: console.debug };
const savedArgv1 = process.argv[1];
const beforeUncaught = process.listeners('uncaughtException');
const beforeUnhandled = process.listeners('unhandledRejection');
const exitCodes: (number | undefined)[] = [];

const flush = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 20));

process.argv[1] = MODULE_PATH;
delete process.env['ATTESTKERN_PLUGIN_WORKER_MAX_FRAME_BYTES'];
Object.defineProperty(process, 'stdin', { configurable: true, get: () => fakeStdin });
vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
  exitCodes.push(code);
  return undefined as never;
}) as never);

const { PluginWorkerMain } = (await import(/* @vite-ignore */ MODULE_URL)) as WorkerModule;

// `run()` 的 installConsole 会改写 console：import 后立即还原，避免污染测试报告。
console.log = savedConsole.log;
console.info = savedConsole.info;
console.debug = savedConsole.debug;

afterAll(() => {
  if (stdinDescriptor !== undefined) Object.defineProperty(process, 'stdin', stdinDescriptor);
  if (savedArgv1 === undefined) process.argv.splice(1, 1);
  else process.argv[1] = savedArgv1;
  for (const listener of process.listeners('uncaughtException')) {
    if (!beforeUncaught.includes(listener)) process.removeListener('uncaughtException', listener);
  }
  for (const listener of process.listeners('unhandledRejection')) {
    if (!beforeUnhandled.includes(listener)) process.removeListener('unhandledRejection', listener);
  }
  vi.restoreAllMocks();
});

test('主模块守卫：argv[1] 指向入口时 import 即启动 run()，stdin 关闭后 exit(0)', async () => {
  assert.equal(PluginWorkerMain.isMainModule(), true);
  fakeStdin.end();
  await flush();
  assert.deepEqual(exitCodes, [0]);
});

test('send：未配置环境变量时帧上限取生产默认 1 MiB', () => {
  const lines: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as never);
  try {
    const worker = new PluginWorkerMain();
    worker.send({ payload: 'x'.repeat(1_100_000) });
    assert.deepEqual(lines, []);
    worker.send({ ok: true });
    assert.equal(lines.length, 1);
  } finally {
    spy.mockRestore();
  }
});
