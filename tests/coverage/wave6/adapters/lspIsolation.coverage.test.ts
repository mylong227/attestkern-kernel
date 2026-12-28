/**
 * wave6 / cov-v：LSP 进程适配器与 JSON-RPC 连接、诊断/代码操作归一化，
 * 隔离阶梯（IsolationLadder）与内置 wasm 执行器（真实 worker + 最小合法 wasm 字节）。
 *
 * LSP 全部 spawn **本机 Node 跑 `attestkern-cov-v-` 临时脚本**，不依赖任何语言服务器、不出网。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, expectTypeOf, vi } from 'vitest';

import { BuiltinWasmRunner } from '../../../../src/kernel/adapters/isolation/builtinWasmRunner.ts';
import { IsolationLadder } from '../../../../src/kernel/adapters/isolation/isolationLadder.ts';
import { WasmMemoryLimits } from '../../../../src/kernel/adapters/isolation/wasmMemoryLimits.ts';
import { LspCodeActionNormalizer } from '../../../../src/kernel/adapters/lsp/lspCodeActionNormalizer.ts';
import { LspDiagnosticsCollector } from '../../../../src/kernel/adapters/lsp/lspDiagnosticsCollector.ts';
import { LspJsonRpcConnection } from '../../../../src/kernel/adapters/lsp/lspJsonRpcConnection.ts';
import { LspProcessAdapter } from '../../../../src/kernel/adapters/lsp/lspProcessAdapter.ts';
import { LspUri } from '../../../../src/kernel/adapters/lsp/lspUri.ts';
import type { CapabilityRecord, IsolationLevel } from '../../../../src/contracts/ports/capability.ts';
import type { IsolationRequest } from '../../../../src/contracts/ports/runtime/isolation/isolationRequest.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-v-lsp-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 单脚本多形态 LSP 假服务器：`node fixture.mjs <mode>`。
 *
 * 模式：basic / slow / die / server-requests / bad-header / crash-on-request。
 * 全部用箭头函数（本仓禁具名函数声明）。
 */
const FIXTURE_SCRIPT = `
const mode = process.argv[2] ?? 'basic';
let buffer = Buffer.alloc(0);
const writeMessage = (message) => {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  process.stdout.write('Content-Length: ' + payload.length + '\\r\\n\\r\\n');
  process.stdout.write(payload);
};
const respond = (id, result) => writeMessage({ jsonrpc: '2.0', id, result });
const notification = (method, params) => writeMessage({ jsonrpc: '2.0', method, params });
const serverRequests = () => {
  writeMessage({ jsonrpc: '2.0', id: 900, method: 'client/registerCapability', params: {} });
  writeMessage({ jsonrpc: '2.0', id: 901, method: 'workspace/configuration', params: {} });
  writeMessage({ jsonrpc: '2.0', id: 902, method: 'window/showMessageRequest', params: {} });
  writeMessage({ jsonrpc: '2.0', id: 903, method: 'unknown/serverRequest', params: {} });
};
const dispatch = (message) => {
  if (message.id === undefined) return;
  if (message.method === 'initialize') {
    if (mode === 'die') { process.exit(1); return; }
    if (mode === 'slow') { setTimeout(() => respond(message.id, {}), 150); return; }
    if (mode === 'server-requests') { serverRequests(); respond(message.id, {}); return; }
    if (mode === 'bad-header') {
      process.stdout.write('Bogus: 1\\r\\n\\r\\n');
      respond(message.id, {});
      return;
    }
    if (mode === 'silent') return;
    respond(message.id, {});
    return;
  }
  if (mode === 'crash-on-request' && message.method === 'textDocument/definition') {
    process.exit(1);
    return;
  }
  if (message.method === 'textDocument/hover') {
    respond(message.id, { contents: { kind: 'markdown', value: 'hovered' } });
    return;
  }
  if (message.method === 'textDocument/definition') {
    respond(message.id, []);
    return;
  }
  if (message.method === 'textDocument/documentSymbol') {
    respond(message.id, []);
    return;
  }
  // silent 模式对**一切**请求都不回（否则非 initialize 请求落到兜底 respond，
  // 超时测试与真实响应赛跑：CI 主机更快时 respond 先到 ⇒ Missing expected rejection）。
  if (mode === 'silent') return;
  respond(message.id, null);
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n');
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString('utf8');
    const match = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (match === null) { buffer = buffer.subarray(1); continue; }
    const bodyStart = headerEnd + 4;
    const length = Number(match[1]);
    if (buffer.length < bodyStart + length) return;
    const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
    buffer = buffer.subarray(bodyStart + length);
    try { dispatch(JSON.parse(body)); } catch { /* 非法帧忽略 */ }
  }
});
// 长驻假服务器最多存活 20s 后自退，避免持有继承的 stderr 管道阻塞
// vitest 5 forks worker 优雅退出（coverage 汇总死锁）。正常路径由内核 kill 秒级回收。
setTimeout(() => process.exit(0), 20000);
setInterval(() => {}, 1000);
`;

const writeFixture = (): string => {
  const file = join(makeTempDir(), 'fixture.mjs');
  writeFileSync(file, FIXTURE_SCRIPT, 'utf8');
  return file;
};

const connectionOf = (
  script: string,
  mode: string,
  options: { readonly requestTimeoutMs?: number } = {},
): LspJsonRpcConnection =>
  new LspJsonRpcConnection({
    command: process.execPath,
    args: [script, mode],
    requestTimeoutMs: options.requestTimeoutMs ?? 10_000,
    answerServerRequest: (method) => ({ answered: method }),
    onNotification: () => undefined,
  });

const adapterOf = (script: string, mode: string): LspProcessAdapter =>
  new LspProcessAdapter(
    {
      rootUri: LspUri.fileToUri(makeTempDir()),
      serverCommand: process.execPath,
      serverArgs: [script, mode],
    },
    { diagnosticsTimeoutMs: 200, requestTimeoutMs: 10_000 },
  );

test('LspJsonRpcConnection：请求超时走 onTimeout（可读错误）', async () => {
  const script = writeFixture();
  const connection = connectionOf(script, 'silent', { requestTimeoutMs: 60 });
  connection.start();
  try {
    // CI 负载下 60ms 可能晚于首个进程事件分派——给 onTimeout 一次重试窗口（100ms 退避），
    // 超时路径本身由 connection.request 的 deadline 驱动，重试不改变被测语义。
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await connection.request(`timeout-probe-${attempt}`, {});
        lastError = new Error('Missing expected rejection.');
      } catch (error) {
        if (/LSP 请求超时/u.test(error instanceof Error ? error.message : String(error))) {
          lastError = undefined;
          break;
        }
        lastError = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (lastError !== undefined) throw lastError;
  } finally {
    connection.forceClose();
  }
});

test('LspJsonRpcConnection：非法帧头丢一字节后仍能解析后续合法帧', async () => {
  const script = writeFixture();
  const connection = connectionOf(script, 'bad-header');
  connection.start();
  try {
    assert.deepEqual(await connection.request('initialize', {}), {});
  } finally {
    connection.forceClose();
  }
});

test('LspProcessAdapter：并发首调共享同一次启动（starting 分支）', async () => {
  const script = writeFixture();
  const adapter = adapterOf(script, 'slow');
  const file = join(makeTempDir(), 'concurrent.ts');
  writeFileSync(file, 'const a = 1;\n', 'utf8');
  const [definitions, references] = await Promise.all([
    adapter.definition(file, 1, 1),
    adapter.references(file, 1, 1),
  ]);
  assert.deepEqual(definitions, []);
  assert.deepEqual(references, []);
  await adapter.shutdown();
});

test('LspProcessAdapter：initialize 失败 ⇒ 回收连接并允许重试/关闭', async () => {
  const script = writeFixture();
  const dying = adapterOf(script, 'die');
  await assert.rejects(dying.definition(join(makeTempDir(), 'x.ts'), 1, 1));
  await dying.shutdown();
  assert.equal(dying.ready, false);
});

test('LspProcessAdapter：已打开文件读取失败 ⇒ syncDocument 仍发 didChange（空文本）', async () => {
  const script = writeFixture();
  const adapter = adapterOf(script, 'basic');
  const missing = join(makeTempDir(), 'missing.ts');
  assert.equal(await adapter.hover(missing, 1, 1), 'hovered');
  assert.equal(await adapter.hover(missing, 1, 1), 'hovered', '第二次走 didChange 分支');
  await adapter.shutdown();
});

test('LspProcessAdapter：服务器反向请求四种方法都被应答（不悬挂）', async () => {
  const script = writeFixture();
  const adapter = adapterOf(script, 'server-requests');
  const file = join(makeTempDir(), 'answers.ts');
  writeFileSync(file, 'let x = 1;\n', 'utf8');
  const definitions = await adapter.definition(file, 1, 1);
  assert.deepEqual(definitions, []);
  await adapter.shutdown();
});

test('LspProcessAdapter：查询期间关闭连接时拒绝请求', async () => {
  const adapter = adapterOf(writeFixture(), 'basic');
  try {
    await adapter.workspaceSymbols('first');
    const pending = adapter.workspaceSymbols('second');
    const closing = adapter.shutdown();
    await assert.rejects(pending, /连接尚未建立/u);
    await closing;
  } finally {
    await adapter.shutdown();
  }
});

test('LspDiagnosticsCollector：不同文件的等待者互不唤醒（settle 跳过分支）', async () => {
  const timers = {
    schedule: (handler: () => void, ms: number) => setTimeout(handler, ms),
    cancel: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const collector = new LspDiagnosticsCollector(timers);
  const fileA = LspUri.uriToFile(LspUri.fileToUri('/repo/a.ts'));
  const fileB = LspUri.uriToFile(LspUri.fileToUri('/repo/b.ts'));
  const first = collector.awaitPublish(fileA, 1_000);
  const second = collector.awaitPublish(fileB, 1_000);
  collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
    uri: LspUri.fileToUri('/repo/a.ts'),
    diagnostics: [],
  });
  assert.equal(await first, true);
  collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
    uri: LspUri.fileToUri('/repo/b.ts'),
    diagnostics: [],
  });
  assert.equal(await second, true);
});

test('LspCodeActionNormalizer：changes 值非数组 / 编辑项非对象 / range 非对象', () => {
  const actions = LspCodeActionNormalizer.normalize([
    {
      title: 'mixed',
      edit: {
        changes: { 'file:///repo/x.ts': 42 },
        documentChanges: [
          {
            textDocument: { uri: 'file:///repo/y.ts' },
            edits: [
              null,
              'nope',
              { range: 'bad', newText: 'z' },
              { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'ok' },
            ],
          },
        ],
      },
    },
  ]);
  assert.deepEqual(actions[0]?.edits.map((edit) => edit.newText), ['ok']);
});

test('WasmMemoryLimits：memory 段缺 limits / LEB128 超长 / 未终止', () => {
  const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const truncatedFlags = Uint8Array.from([...HEADER, 0x05, 0x01, 0x01]);
  const missing = WasmMemoryLimits.scan(truncatedFlags);
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.reason, /截断/u);

  const tooLong = Uint8Array.from([
    ...HEADER,
    0x05, 0x09, 0x01, 0x01, 0x00,
    0x80, 0x80, 0x80, 0x80, 0x80, 0x00,
  ]);
  const overlong = WasmMemoryLimits.scan(tooLong);
  assert.equal(overlong.ok, false);
  if (!overlong.ok) assert.match(overlong.reason, /LEB128/u);

  const unterminated = Uint8Array.from([...HEADER, 0x05, 0x80]);
  const unterminatedResult = WasmMemoryLimits.scan(unterminated);
  assert.equal(unterminatedResult.ok, false);
  if (!unterminatedResult.ok) assert.match(unterminatedResult.reason, /LEB128/u);

  expectTypeOf(WasmMemoryLimits).not.toExtend<new () => object>();
  const valid = Uint8Array.from([...HEADER, 0x05, 0x04, 0x01, 0x01, 0x02, 0x04]);
  assert.deepEqual(WasmMemoryLimits.scan(valid), { ok: true, memories: [{ minPages: 2, maxPages: 4 }] });
});

const WASM_HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const WASM_ASSET = { asset: {}, schemaKind: 'wasm-skill' } as unknown as CapabilityRecord;

/** 无限循环模块（`loop { br 0 }`）⇒ 只能靠 worker terminate 中止。 */
const FOREVER_MODULE = Uint8Array.from([
  ...WASM_HEADER,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x0b, 0x01, 0x07, 0x70, 0x72, 0x6f, 0x63, 0x65, 0x73, 0x73, 0x00, 0x00,
  0x0a, 0x0b, 0x01, 0x09, 0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b,
]);

/** 声明了一个 import 的模块（默认拒绝全部宿主能力）。 */
const IMPORT_MODULE = Uint8Array.from([
  ...WASM_HEADER,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x02, 0x0b, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x03, 0x66, 0x6f, 0x6f, 0x00, 0x00,
]);

/** 入口执行 `unreachable` 的模块。 */
const TRAP_MODULE = Uint8Array.from([
  ...WASM_HEADER,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x0b, 0x01, 0x07, 0x70, 0x72, 0x6f, 0x63, 0x65, 0x73, 0x73, 0x00, 0x00,
  0x0a, 0x05, 0x01, 0x03, 0x00, 0x00, 0x0b,
]);

const wasmRequest = (bytes: Uint8Array): IsolationRequest<unknown> => ({
  asset: WASM_ASSET,
  payload: { kind: 'wasm-module', bytes, fuel: 1_000 },
});

test('BuiltinWasmRunner：超时 ⇒ terminate 并回 timeout 拒因', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 120 });
  const result = await runner.run(wasmRequest(FOREVER_MODULE));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.denied.code, 'timeout');
    assert.match(result.denied.reason, /时间预算/u);
  }
});

test('BuiltinWasmRunner：声明 import ⇒ imports-denied；入口 unreachable ⇒ trap', async () => {
  const runner = new BuiltinWasmRunner({ timeoutMs: 5_000 });
  const imported = await runner.run(wasmRequest(IMPORT_MODULE));
  assert.equal(imported.ok, false);
  if (!imported.ok) {
    assert.equal(imported.denied.code, 'payload-unsupported');
    assert.match(imported.denied.reason, /env\.foo/u);
  }
  const trapped = await runner.run(wasmRequest(TRAP_MODULE));
  assert.equal(trapped.ok, false);
  if (!trapped.ok) assert.equal(trapped.denied.code, 'trap');
});

test('IsolationLadder：未知隔离档、执行器缺失与不兼容载荷均不得运行闭包', async () => {
  const ladder = new IsolationLadder({ allowDowngrade: true });
  const asset = { ...WASM_ASSET, governance: { ...WASM_ASSET.governance, isolation: 'wasm' as const } };
  let calls = 0;
  for (const level of ['bogus' as IsolationLevel, 'wasm', 'os-sandbox', 'vm'] as const) {
    const result = await ladder.run({
      asset, level, payload: { kind: 'closure', run: () => { calls += 1; } },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.denied.code, level === 'vm' ? 'payload-unsupported' : 'level-unavailable');
  }
  assert.equal(calls, 0);
});

test('IsolationLadder：探测结果过期时，执行阶段仍须拒绝失效的档位和载荷', async () => {
  const ladder = new IsolationLadder();
  const asset = { ...WASM_ASSET, governance: { ...WASM_ASSET.governance, isolation: 'in-process' as const } };
  // 模拟外部探测报告可用，但交付时未安装对应执行器。
  vi.spyOn(ladder, 'available').mockReturnValue(true);
  const payload = { kind: 'js-source' as const, code: '1' };
  for (const level of ['wasm', 'os-sandbox', 'bogus' as IsolationLevel] as const) {
    const declared = { ...asset, governance: { ...asset.governance, isolation: level } };
    const result = await ladder.run({ asset: declared, level, payload });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.denied.code, 'level-unavailable');
      assert.equal(result.denied.level, level);
    }
  }
  const malformed = { kind: 'unknown' } as unknown as IsolationRequest<number>['payload'];
  const vm = await ladder.run({ asset, level: 'vm', payload: malformed });
  assert.equal(vm.ok, false);
  if (!vm.ok) assert.equal(vm.denied.code, 'payload-unsupported');
});
