/**
 * 代码解释器（PTC / code mode）闭环测试（2026-11-10 审计 P0 回归）。
 *
 * 背景：`CodeInterpreter` 用 `WorkerEntryUrl.resolve(import.meta.url, 'codeSandboxWorker')`
 * 拉起入口，但仓库里**没有** `codeSandboxWorker` 文件 ⇒ `run_code` 工具在模型侧恒失败，
 * 而它仍注册在生产工具表里。本文件钉住：
 *  A. 入口文件真实存在；
 *  B. 程序可在 Worker 中执行并回传日志/返回值；
 *  C. 程序内 `call()` 经宿主执行并回传输出，失败可被程序 try/catch；
 *  D. 日志/输出有界（模型代码不可撑爆宿主内存）。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import { CodeInterpreter } from '../../src/kernel/adapters/tool/code/codeInterpreter.ts';
import { WorkerEntryUrl } from '../../src/kernel/util/concurrency/workerEntryUrl.ts';

/** 宿主侧 execute 桩：把参数原样回显。 */
const echoExecute = async (call: {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}): Promise<ToolResult> => ({
  callId: call.id,
  ok: true,
  output: `echo:${call.name}:${JSON.stringify(call.arguments)}`,
});

test('WorkerEntryUrl：按调用模块扩展名选择同产物入口', () => {
  assert.equal(
    WorkerEntryUrl.resolve('file:///pkg/dist/kernel/a.js', 'worker').href,
    'file:///pkg/dist/kernel/worker.js',
  );
  assert.equal(
    WorkerEntryUrl.resolve('file:///pkg/src/kernel/a.ts', 'worker').href,
    'file:///pkg/src/kernel/worker.ts',
  );
});

test('Worker 入口文件必须存在（防再次丢失）', () => {
  const entry = WorkerEntryUrl.resolve(
    new URL('../../src/kernel/adapters/tool/code/codeInterpreter.ts', import.meta.url).href,
    'codeSandboxWorker',
  );
  assert.equal(existsSync(fileURLToPath(entry)), true, `Worker 入口不存在：${entry.href}`);
});

test('程序执行：日志与返回值进入输出', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run('log("hello"); return 41 + 1;', {
    execute: echoExecute,
  });
  assert.equal(result.ok, true, `执行应成功，实际输出：${result.output}`);
  assert.match(result.output, /hello/u);
  assert.match(result.output, /42/u);
});

test('程序内 call 经宿主执行并回传输出', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run(
    'const out = await call("lookup", { key: "alpha" }); log(out);',
    { execute: echoExecute },
  );
  assert.equal(result.ok, true, result.output);
  assert.equal(result.calls, 1);
  assert.match(result.output, /echo:lookup:\{"key":"alpha"\}/u);
});

test('工具调用失败可在程序内 try/catch（不拖垮整个程序）', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run(
    'try { await call("denied", {}); } catch (error) { log("caught:" + error.message); }',
    {
      execute: async (call) => ({ callId: call.id, ok: false, error: '策略拒绝' }),
    },
  );
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /caught:.*策略拒绝/u);
});

test('程序体没有宿主权限：process/require/Function/import 全部不可达', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run(
    [
      'log("process=" + typeof process);',
      'log("require=" + typeof require);',
      'log("gprocess=" + typeof globalThis.process);',
      'try { Function("return typeof process")(); log("function-allowed"); } catch { log("function-blocked"); }',
      'try { await import("node:fs"); log("import-allowed"); } catch { log("import-blocked"); }',
      'try { log("escape=" + ({}).constructor.constructor("return typeof process")()); } catch { log("escape-blocked"); }',
      'try { log("call-escape=" + call.constructor("return typeof process")()); } catch { log("call-escape-blocked"); }',
    ].join('\n'),
    { execute: echoExecute },
  );
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /process=undefined/u);
  assert.match(result.output, /require=undefined/u);
  assert.match(result.output, /gprocess=undefined/u);
  assert.match(result.output, /function-blocked/u);
  assert.match(result.output, /import-blocked/u);
  assert.match(result.output, /escape-blocked/u);
  assert.match(result.output, /call-escape-blocked/u);
  assert.doesNotMatch(result.output, /function-allowed|import-allowed|escape=/u);
});

test('日志预算：海量日志不得把输出撑到无界', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run(
    'for (let i = 0; i < 2000; i += 1) log("x".repeat(2000));',
    { execute: echoExecute },
  );
  assert.equal(result.ok, true);
  assert.ok(
    result.output.length <= CodeInterpreter.MAX_COLLECTED_LOG_CHARS + 1024,
    `输出必须被预算截断（实际 ${String(result.output.length)} 字符）`,
  );
});

test('桥接返回值/错误不得携带宿主 realm 对象（跨 realm 原型链逃逸）', async () => {
  const interpreter = new CodeInterpreter();
  const result = await interpreter.run(
    [
      // 成功返回的 Promise 与失败抛出的 Error 都必须是**上下文 realm** 的对象。
      'const pending = call("echo", {});',
      'let fromValue = "";',
      'try { fromValue = String(pending.constructor.constructor("return typeof process")()); } catch { fromValue = "blocked"; }',
      'log("value-escape=" + fromValue);',
      'await pending;',
      'let fromError = "";',
      'try { await call("fail", {}); } catch (error) {',
      '  try { fromError = String(error.constructor.constructor("return typeof process")()); } catch { fromError = "blocked"; }',
      '}',
      'log("error-escape=" + fromError);',
    ].join('\n'),
    {
      execute: async (call) =>
        call.name === 'fail'
          ? { callId: call.id, ok: false, error: '策略拒绝' }
          : { callId: call.id, ok: true, output: 'ok' },
    },
  );
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /value-escape=blocked/u);
  assert.match(result.output, /error-escape=blocked/u);
  assert.doesNotMatch(result.output, /escape=object/u);
});
