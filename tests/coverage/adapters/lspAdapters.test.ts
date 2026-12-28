/**
 * 域 A / LSP 适配器补测：坐标与结果归一化、诊断收集器、JSON-RPC 分帧与进程级适配器。
 *
 * 进程级用例只 spawn **本机 Node 跑临时脚本**（前缀 `attestkern-cov-a-`），不依赖任何语言服务器。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test, vi } from 'vitest';
import { spawn } from 'node:child_process';

import { LspCodeActionNormalizer } from '../../../src/kernel/adapters/lsp/lspCodeActionNormalizer.ts';
import { LspDiagnosticsCollector } from '../../../src/kernel/adapters/lsp/lspDiagnosticsCollector.ts';
import { LspFramingError } from '../../../src/kernel/adapters/lsp/lspFramingError.ts';
import { LspJsonRpcConnection } from '../../../src/kernel/adapters/lsp/lspJsonRpcConnection.ts';
import { LspPosition } from '../../../src/kernel/adapters/lsp/lspPosition.ts';
import { LspProcessAdapter } from '../../../src/kernel/adapters/lsp/lspProcessAdapter.ts';
import { LspResultNormalizer } from '../../../src/kernel/adapters/lsp/lspResultNormalizer.ts';
import { LspSymbolNormalizer } from '../../../src/kernel/adapters/lsp/lspSymbolNormalizer.ts';
import { LspUri } from '../../../src/kernel/adapters/lsp/lspUri.ts';
import { LspInstaller } from '../../../src/kernel/config/lspInstaller.ts';
import { runtimeLimits } from '../../../src/kernel/util/api/limits.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-a-'));
  tempDirs.push(dir);
  return dir;
};

const writeScript = (body: string): string => {
  const file = join(makeTempDir(), 'server.mjs');
  // 统一兜底：假服务器最多存活 20s 后自退，避免测超时/崩溃路径的用例残留长驻进程，
  // 持有继承的 stderr 管道阻塞 vitest 5 forks worker 优雅退出（coverage 汇总死锁）。
  // 正常路径由内核 close()/forceClose() 的 kill 先行回收（秒级），此处仅兜底不改语义。
  writeFileSync(file, `${body}\nsetTimeout(() => process.exit(0), 20000);\n`, 'utf8');
  return file;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const delay = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

/** 诊断收集器的键由 URI 反解得到：用同一往返得到平台原生路径，避免 Windows 反斜杠差异。 */
const fileKeyOf = (filePath: string): string => LspUri.uriToFile(LspUri.fileToUri(filePath));

// ------------------------------ 坐标 / URI / 分帧错误 ------------------------------

test('LspPosition / LspUri：0-based → 1-based；file:// 往返与畸形 URI 降级', () => {
  assert.deepEqual(LspPosition.toOneBased({ line: 0, character: 0 }), {
    line: 1,
    character: 1,
  });
  assert.equal(LspPosition.toOneBased(null), null);
  assert.equal(LspPosition.toOneBased({ line: '0', character: 0 }), null);
  assert.equal(LspPosition.toOneBased({ line: 0 }), null);

  const uri = LspUri.fileToUri('/repo/src/a.ts');
  assert.match(uri, /^file:\/\//u);
  assert.equal(LspUri.uriToFile(uri), fileURLToPath(uri));
  assert.equal(LspUri.uriToFile('untitled:Untitled-1'), 'untitled:Untitled-1');
  assert.equal(LspUri.uriToFile('file:///bad%zz'), 'file:///bad%zz');

  const error = new LspFramingError('frame-too-large', 'too big', 42);
  assert.equal(error.name, 'LspFramingError');
  assert.equal(error.code, 'frame-too-large');
  assert.equal(error.limitBytes, 42);
});

// ------------------------------ LspResultNormalizer ------------------------------

test('LspResultNormalizer：Location 归一化 / hover 三形态 / languageId 查表', () => {
  assert.deepEqual(LspResultNormalizer.toLocations(null), []);
  assert.deepEqual(LspResultNormalizer.toLocations(undefined), []);
  assert.deepEqual(
    LspResultNormalizer.toLocations({
      uri: 'file:///repo/a.ts',
      range: { start: { line: 0, character: 1 }, end: { line: 2, character: 3 } },
    }),
    [
      {
        uri: LspUri.uriToFile('file:///repo/a.ts'),
        range: { start: { line: 1, character: 2 }, end: { line: 3, character: 4 } },
      },
    ],
  );
  assert.deepEqual(LspResultNormalizer.toLocations([null, 'x', { uri: 'u' }, { range: {} }]), []);

  assert.equal(LspResultNormalizer.hoverText(null), undefined);
  assert.equal(LspResultNormalizer.hoverText('string'), undefined);
  assert.equal(LspResultNormalizer.hoverText({}), undefined);
  assert.equal(LspResultNormalizer.hoverText({ contents: 'plain' }), 'plain');
  assert.equal(
    LspResultNormalizer.hoverText({
      contents: ['first', { value: 'second' }, null, { language: 'ts' }],
    }),
    'first\nsecond\n\n',
  );
  assert.equal(
    LspResultNormalizer.hoverText({ contents: { kind: 'markdown', value: 'doc' } }),
    'doc',
  );
  assert.equal(LspResultNormalizer.hoverText({ contents: { kind: 'markdown' } }), undefined);

  assert.equal(LspResultNormalizer.languageId('/a/b.ts'), 'typescript');
  assert.equal(LspResultNormalizer.languageId('/a/b.TSX'), 'typescriptreact');
  assert.equal(LspResultNormalizer.languageId('/a/no-extension'), 'plaintext');
  assert.equal(LspResultNormalizer.languageId('/a/b.unknown'), 'plaintext');
});

// ------------------------------ LspSymbolNormalizer ------------------------------

test('LspSymbolNormalizer：层级 / 扁平 / workspace 两种形状与文件起点占位', () => {
  const hierarchical = LspSymbolNormalizer.normalize(
    [
      {
        name: 'Kernel',
        kind: 5,
        selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } },
        children: [
          {
            name: 'run',
            kind: 6,
            range: { start: { line: 2, character: 2 }, end: { line: 4, character: 3 } },
          },
          { name: '' },
          42,
        ],
      },
      { name: 'noRange', kind: 12 },
      { name: 'uriOnly', kind: 12, location: { uri: 'file:///repo/only.ts' } },
      { name: 'nonFileUri', kind: 12, location: { uri: 'untitled:1', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } } },
    ],
    '/fallback.ts',
  );
  assert.equal(hierarchical[0]?.name, 'Kernel');
  assert.equal(hierarchical[0]?.kind, 'class');
  assert.equal(hierarchical[1]?.name, '  run');
  assert.equal(hierarchical[1]?.kind, 'method');
  assert.equal(hierarchical[1]?.range.start.line, 3);
  const uriOnly = hierarchical.find((symbol) => symbol.name === 'uriOnly');
  assert.equal(uriOnly?.file, LspUri.uriToFile('file:///repo/only.ts'));
  assert.deepEqual(uriOnly?.range, { start: { line: 1, character: 1 }, end: { line: 1, character: 1 } });
  const nonFile = hierarchical.find((symbol) => symbol.name === 'nonFileUri');
  assert.equal(nonFile?.file, 'untitled:1');
  assert.equal(hierarchical.some((symbol) => symbol.name === 'noRange'), false);

  const flatRange = LspSymbolNormalizer.normalize(
    { name: 'flat', kind: 12, location: { uri: 'file:///repo/f.ts', range: { start: { line: 1, character: 1 }, end: { line: 1, character: 5 } } } },
    '/fallback.ts',
  );
  assert.equal(flatRange[0]?.range.start.line, 2);

  assert.deepEqual(LspSymbolNormalizer.normalize(null, '/f'), []);
  assert.deepEqual(LspSymbolNormalizer.normalize('bad', '/f'), []);

  const workspace = LspSymbolNormalizer.normalizeWorkspace(
    [
      {
        name: 'wsFlat',
        kind: 12,
        containerName: ' Mod ',
        location: { uri: 'file:///repo/w.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      },
      {
        name: 'wsNoRange',
        kind: 13,
        location: { uri: 'file:///repo/w2.ts' },
      },
      {
        name: 'wsFallback',
        kind: 14,
        location: { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } },
      },
      { name: 'wsNoLocation', kind: 14 },
      { name: '', kind: 1 },
      null,
      { name: 'wsNonFile', kind: 4, location: { uri: 'https://example.com/x' } },
    ],
    '(query)',
  );
  assert.deepEqual(workspace[0], {
    name: 'wsFlat',
    kind: 'function',
    file: LspUri.uriToFile('file:///repo/w.ts'),
    range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
    container: 'Mod',
  });
  assert.equal(workspace[1]?.name, 'wsNoRange');
  assert.deepEqual(workspace[1]?.range, { start: { line: 1, character: 1 }, end: { line: 1, character: 1 } });
  assert.equal(workspace[2]?.file, '(query)');
  assert.equal(workspace.some((symbol) => symbol.name === 'wsNoLocation'), false);
  assert.equal(workspace.some((symbol) => symbol.name === 'wsNonFile'), false);

  assert.equal(LspSymbolNormalizer.kindName(1), 'file');
  assert.equal(LspSymbolNormalizer.kindName(26), 'type-parameter');
  assert.equal(LspSymbolNormalizer.kindName(999), 'symbol#999');
  assert.equal(LspSymbolNormalizer.kindName(1.5), 'symbol#0');
  assert.equal(LspSymbolNormalizer.kindName('5'), 'symbol#0');
});

test('LspSymbolNormalizer：符号数量上限（500）', () => {
  const many = Array.from({ length: 520 }, (_unused, index) => ({
    name: `s${String(index)}`,
    kind: 12,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
  }));
  assert.equal(LspSymbolNormalizer.normalize(many, '/f').length, 500);
  assert.equal(LspSymbolNormalizer.normalizeWorkspace(many, '/f').length, 500);
});

// ------------------------------ LspCodeActionNormalizer ------------------------------

test('LspCodeActionNormalizer：changes / documentChanges / 形状剔除 / 上限', () => {
  const actions = LspCodeActionNormalizer.normalize([
    {
      title: '  fix imports  ',
      kind: 'quickfix',
      isPreferred: true,
      edit: {
        changes: {
          'file:///repo/a.ts': [
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'A' },
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
          ],
          'untitled:1': [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: 'B' }],
        },
        documentChanges: [
          {
            textDocument: { uri: 'file:///repo/b.ts', version: 1 },
            edits: [{ range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } }, newText: 'C' }],
          },
          { kind: 'create', uri: 'file:///repo/new.ts' },
          { textDocument: null },
          { textDocument: { uri: '' } },
          null,
        ],
      },
    },
    { title: 'command only', command: { command: 'do', arguments: [] } },
    { title: '   ' },
    { title: 'bad edits', edit: { changes: 'nope', documentChanges: 'nope' } },
    null,
    'x',
  ]);
  assert.equal(actions.length, 3);
  assert.equal(actions[0]?.title, 'fix imports');
  assert.equal(actions[0]?.kind, 'quickfix');
  assert.equal(actions[0]?.isPreferred, true);
  assert.deepEqual(
    actions[0]?.edits.map((edit) => edit.newText),
    ['A', 'B', 'C'],
  );
  assert.equal(actions[0]?.edits[0]?.file, LspUri.uriToFile('file:///repo/a.ts'));
  assert.equal(actions[1]?.kind, undefined);
  assert.equal(actions[1]?.isPreferred, false);
  assert.deepEqual(actions[1]?.edits, []);
  assert.deepEqual(actions[2]?.edits, []);

  assert.deepEqual(LspCodeActionNormalizer.normalize(null), []);
  assert.equal(LspCodeActionNormalizer.normalize({ title: 'single' }).length, 1);

  const capped = LspCodeActionNormalizer.normalize([
    {
      title: 'many',
      edit: {
        changes: {
          'file:///a.ts': Array.from({ length: 30 }, (_unused, index) => ({
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
            newText: String(index),
          })),
        },
      },
    },
  ]);
  assert.equal(capped[0]?.edits.length, 20);

  const manyActions = Array.from({ length: 60 }, (_unused, index) => ({ title: `a${String(index)}` }));
  assert.equal(LspCodeActionNormalizer.normalize(manyActions).length, 50);
});

// ------------------------------ LspDiagnosticsCollector ------------------------------

interface ScheduledTimer {
  readonly handler: () => void;
  readonly timeoutMs: number;
  cancelled: boolean;
}

const timerHarness = (): {
  readonly timers: ConstructorParameters<typeof LspDiagnosticsCollector>[0];
  readonly scheduled: ScheduledTimer[];
} => {
  const scheduled: ScheduledTimer[] = [];
  return {
    scheduled,
    timers: {
      schedule: (handler: () => void, timeoutMs: number) => {
        const timer: ScheduledTimer = { handler, timeoutMs, cancelled: false };
        scheduled.push(timer);
        return timer;
      },
      cancel: (handle: unknown) => {
        (handle as ScheduledTimer).cancelled = true;
      },
    } as unknown as ConstructorParameters<typeof LspDiagnosticsCollector>[0],
  };
};

test('LspDiagnosticsCollector：推送消费 / 归一化 / 严重度 / 非法条目剔除', () => {
  const { timers } = timerHarness();
  const collector = new LspDiagnosticsCollector(timers);
  assert.equal(collector.accept('other/notification', {}), false);
  assert.equal(collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, null), false);
  assert.equal(collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, { uri: 42 }), false);
  assert.equal(
    collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
      uri: 'file:///repo/a.ts',
      diagnostics: 'not-array',
    }),
    true,
  );

  const accepted = collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
    uri: LspUri.fileToUri('/repo/b.ts'),
    diagnostics: [
      {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } },
        severity: 1,
        message: 'error here',
        source: 'ts',
        code: 1234,
      },
      {
        range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
        severity: 3,
        message: 'info',
      },
      {
        range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
        severity: 4,
        message: 'hint',
      },
      {
        range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
        message: 'default severity',
      },
      null,
      { range: { start: { line: 0 } }, message: 'bad range' },
      { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } },
    ],
  });
  assert.equal(accepted, true);
  const cached = collector.cached(fileKeyOf('/repo/b.ts'));
  assert.equal(cached.length, 4);
  assert.equal(cached[0]?.severity, 'error');
  assert.equal(cached[0]?.code, '1234');
  assert.equal(cached[0]?.source, 'ts');
  assert.equal(cached[1]?.severity, 'info');
  assert.equal(cached[2]?.severity, 'hint');
  assert.equal(cached[3]?.severity, 'warning');
  assert.deepEqual(cached[0]?.range.start, { line: 1, character: 1 });
  assert.deepEqual(collector.cached(fileKeyOf('/repo/a.ts')), []);
  assert.deepEqual(collector.cached('/never.ts'), []);
});

test('LspDiagnosticsCollector：等待者被推送唤醒 / 超时 / clear 释放', async () => {
  const { timers, scheduled } = timerHarness();
  const collector = new LspDiagnosticsCollector(timers);
  const waiting = collector.awaitPublish(fileKeyOf('/repo/w.ts'), 1_000);
  assert.equal(scheduled.length, 1);
  collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
    uri: LspUri.fileToUri('/repo/w.ts'),
    diagnostics: [],
  });
  assert.equal(await waiting, true);
  assert.equal(scheduled[0]?.cancelled, true);

  const timingOut = collector.awaitPublish(fileKeyOf('/repo/t.ts'), 5);
  const timer = scheduled[1];
  assert.ok(timer !== undefined);
  timer.handler();
  assert.equal(await timingOut, false);

  const cleared = collector.awaitPublish(fileKeyOf('/repo/c.ts'), 1_000);
  collector.clear();
  assert.equal(await cleared, false);
  assert.equal(scheduled[2]?.cancelled, true);

  const clearedTwice = collector.clear();
  assert.equal(clearedTwice, undefined);
});

test('LspDiagnosticsCollector：缓存条目上限淘汰最早写入', () => {
  const { timers } = timerHarness();
  const collector = new LspDiagnosticsCollector(timers);
  for (let index = 0; index < 513; index += 1) {
    collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
      uri: LspUri.fileToUri(`/repo/file-${String(index)}.ts`),
      diagnostics: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          message: `m${String(index)}`,
        },
      ],
    });
  }
  assert.deepEqual(collector.cached(fileKeyOf('/repo/file-0.ts')), []);
  assert.equal(collector.cached(fileKeyOf('/repo/file-511.ts'))[0]?.message, 'm511');
  assert.equal(collector.cached(fileKeyOf('/repo/file-512.ts'))[0]?.message, 'm512');
  collector.accept(LspDiagnosticsCollector.NOTIFICATION_METHOD, {
    uri: LspUri.fileToUri('/repo/file-512.ts'),
    diagnostics: [
      {
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        message: 'updated',
      },
    ],
  });
  assert.equal(collector.cached(fileKeyOf('/repo/file-512.ts'))[0]?.message, 'updated');
});

// ------------------------------ LspJsonRpcConnection ------------------------------

const FIXTURE_SERVER = `
const handlers = {
  initialize: () => ({}),
  shutdown: () => null,
  echo: (params) => params,
  pid: () => process.pid,
  fail: () => { throw new Error('server-side-failure'); },
  quit: () => { process.exit(3); },
  'textDocument/definition': (params) => [
    { uri: 'file:///repo/def.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } } },
  ],
  'textDocument/references': () => [
    { uri: 'file:///repo/ref-a.ts', range: { start: { line: 1, character: 1 }, end: { line: 1, character: 4 } } },
    { uri: 'file:///repo/ref-b.ts', range: { start: { line: 2, character: 0 }, end: { line: 2, character: 1 } } },
  ],
  'textDocument/hover': (params) => ({ contents: { kind: 'markdown', value: 'hover: ' + String(params?.textDocument?.uri) } }),
  'textDocument/documentSymbol': () => [
    { name: 'Root', kind: 5, range: { start: { line: 0, character: 0 }, end: { line: 9, character: 0 } }, children: [{ name: 'child', kind: 6, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] },
  ],
  'workspace/symbol': (params) => [
    { name: 'ws-' + String(params?.query), kind: 12, containerName: 'mod', location: { uri: 'file:///repo/ws.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } },
  ],
  'textDocument/codeAction': () => [
    { title: 'apply fix', kind: 'quickfix', edit: { changes: { 'file:///repo/c.ts': [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: 'FIX' }] } } },
  ],
  'textDocument/didOpen': (params) => {
    if (!String(params?.textDocument?.uri).includes('nopublish')) {
      notification('textDocument/publishDiagnostics', {
        uri: params.textDocument.uri,
        diagnostics: [
          { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, severity: 1, message: 'fresh diagnostic', source: 'fixture' },
        ],
      });
    }
  },
  'textDocument/didChange': (params) => {
    notification('textDocument/publishDiagnostics', {
      uri: params.textDocument.uri,
      diagnostics: [
        { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } }, severity: 2, message: 'changed diagnostic' },
      ],
    });
  },
};

let buffer = Buffer.alloc(0);
const writeMessage = (message) => {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  process.stdout.write('Content-Length: ' + payload.length + '\\r\\n\\r\\n');
  process.stdout.write(payload);
};
const notification = (method, params) => writeMessage({ jsonrpc: '2.0', method, params });
let requester;
const dispatch = (message) => {
  if (message.method === 'ask-client') {
    requester = message.id;
    writeMessage({ jsonrpc: '2.0', id: 99, method: 'server/register' });
    return;
  }
  if (requester !== undefined && message.id === 99 && message.method === undefined) {
    writeMessage({ jsonrpc: '2.0', id: requester, result: message.result });
    return;
  }
  const handler = handlers[message.method];
  if (message.id !== undefined) {
    if (handler === undefined) {
      writeMessage({ jsonrpc: '2.0', id: message.id, error: { message: 'unknown-method' } });
      return;
    }
    try {
      writeMessage({ jsonrpc: '2.0', id: message.id, result: handler(message.params) });
    } catch (error) {
      writeMessage({ jsonrpc: '2.0', id: message.id, error: { message: String(error.message ?? error) } });
    }
    return;
  }
  if (handler !== undefined) handler(message.params);
  if (message.method === 'exit') process.exit(0);
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n');
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString('utf8');
    const match = /Content-Length:\\s*(\\d+)/i.exec(header);
    if (match === null) {
      buffer = buffer.subarray(1);
      continue;
    }
    const length = Number(match[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) return;
    const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
    buffer = buffer.subarray(bodyStart + length);
    try {
      dispatch(JSON.parse(body));
    } catch {
      /* 非法帧忽略 */
    }
  }
});
`;

vi.mock('node:child_process', async importOriginal => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return { ...real, spawn: vi.fn(real.spawn) };
});

const connectionOf = (scriptPath: string): LspJsonRpcConnection =>
  new LspJsonRpcConnection({
    command: process.execPath,
    args: [scriptPath],
    requestTimeoutMs: 30_000,
    answerServerRequest: (method: string) => ({ answered: method }),
    onNotification: (method: string, params: unknown) => {
      notifications.push({ method, params });
    },
  });

const notifications: { method: string; params: unknown }[] = [];

test('LspJsonRpcConnection：请求-响应 / 通知 / close / forceClose / 死亡后拒绝', async () => {
  notifications.length = 0;
  const script = writeScript(FIXTURE_SERVER);
  const connection = connectionOf(script);
  assert.equal(connection.isDead, false);
  connection.start();
  connection.start();
  const proc = vi.mocked(spawn).mock.results.at(-1)?.value;
  assert.ok(proc?.pid);
  assert.doesNotThrow(() => proc.stdin?.emit('error', new Error('EPIPE')));
  assert.doesNotThrow(() => proc.stdout?.emit('error', new Error('ENOPIPE')));
  assert.deepEqual(await connection.request('echo', { a: 1 }), { a: 1 });
  assert.equal(await connection.request('pid', {}), proc.pid, '关闭连接时必须能直接终止语言服务进程');
  assert.deepEqual(await connection.request('initialize', {}), {});
  await delay(20);
  assert.equal(notifications.some((item) => item.method === 'textDocument/publishDiagnostics'), false);
  await assert.rejects(connection.request('fail', {}), /server-side-failure/u);
  await connection.close();
  await connection.close();

  const second = connectionOf(script);
  second.start();
  assert.deepEqual(await second.request('initialize', {}), {});
  second.forceClose();
  assert.equal(second.isDead, false);
  const noStdin = second.request('echo', {});
  await assert.rejects(noStdin, /stdin 不可用/u);
  second.forceClose();

  const dying = connectionOf(script);
  dying.start();
  await assert.rejects(dying.request('quit', {}), /LSP 子进程已退出/u);
  assert.equal(dying.isDead, true);
  await assert.rejects(dying.request('echo', {}), /LSP 子进程已退出/u);
  dying.forceClose();

  const absent = new LspJsonRpcConnection({
    command: join(makeTempDir(), 'missing.exe'), args: [], answerServerRequest: () => null,
  });
  absent.start();
  try { await assert.rejects(absent.request('initialize', {}), /ENOENT/u); }
  finally { absent.forceClose(); }
});

test('LspJsonRpcConnection：分帧超限 fail-closed，丢弃缓冲后可继续', async () => {
  const headerBomb = writeScript(`
setTimeout(() => {
  process.stdout.write('X'.repeat(70 * 1024));
}, 60);
setTimeout(() => {
  const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { recovered: true } }));
  process.stdout.write('Content-Length: ' + payload.length + '\\r\\n\\r\\n');
  process.stdout.write(payload);
}, 120);
setInterval(() => {}, 1000);
`);
  const connection = connectionOf(headerBomb);
  connection.start();
  const first = connection.request('anything', {});
  try {
    await first;
    assert.fail('应当因帧头超限被拒绝');
  } catch (error) {
    assert.ok(error instanceof LspFramingError);
    assert.equal(error.code, 'header-too-large');
    assert.equal(error.limitBytes, LspJsonRpcConnection.MAX_HEADER_BYTES);
  }
  assert.deepEqual(await connection.request('recover', {}), { recovered: true });
  connection.forceClose();

  const frameBomb = writeScript(`
setTimeout(() => {
  process.stdout.write('Content-Length: 999999999\\r\\n\\r\\n');
}, 60);
setInterval(() => {}, 1000);
`);
  const frameConnection = connectionOf(frameBomb);
  frameConnection.start();
  try {
    await frameConnection.request('anything', {});
    assert.fail('应当因声明帧长超限被拒绝');
  } catch (error) {
    assert.ok(error instanceof LspFramingError);
    assert.equal(error.code, 'frame-too-large');
    assert.equal(error.limitBytes, LspJsonRpcConnection.MAX_FRAME_BYTES);
  }
  frameConnection.forceClose();
});

test('LspJsonRpcConnection：没有应答器时反向请求收到空对象，连接仍可用', async () => {
  const connection = new LspJsonRpcConnection({
    command: process.execPath,
    args: [writeScript(FIXTURE_SERVER)],
  });
  connection.start();
  try {
    assert.deepEqual(await connection.request('ask-client', {}), {});
    assert.equal(await connection.request('echo', 'ready'), 'ready');
  } finally {
    connection.forceClose();
  }
});

test('LspJsonRpcConnection：非法 JSON 帧整帧丢弃、服务器请求被应答、通知转发', async () => {
  notifications.length = 0;
  const script = writeScript(`
setTimeout(() => {
  const bad = Buffer.from('not-json');
  process.stdout.write('Content-Length: ' + bad.length + '\\r\\n\\r\\n');
  process.stdout.write(bad);
  const request = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'server/register' }));
  process.stdout.write('Content-Length: ' + request.length + '\\r\\n\\r\\n');
  process.stdout.write(request);
  const note = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'server/notice', params: { n: 1 } }));
  process.stdout.write('Content-Length: ' + note.length + '\\r\\n\\r\\n');
  process.stdout.write(note);
  const response = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'after-garbage' }));
  process.stdout.write('Content-Length: ' + response.length + '\\r\\n\\r\\n');
  process.stdout.write(response);
  setTimeout(() => process.exit(0), 500);
}, 80);
`);
  const connection = connectionOf(script);
  connection.start();
  assert.equal(await connection.request('anything', {}), 'after-garbage');
  await delay(30);
  assert.equal(notifications.some((item) => item.method === 'server/notice'), true);
  connection.forceClose();
});

// ------------------------------ LspProcessAdapter ------------------------------

const ADAPTER_FIXTURE = FIXTURE_SERVER;

const adapterOf = (
  script: string,
  _files: readonly string[],
  options: { readonly diagnosticsTimeoutMs?: number; readonly requestTimeoutMs?: number } = {},
): LspProcessAdapter =>
  new LspProcessAdapter(
    {
      rootUri: LspUri.fileToUri(makeTempDir()),
      serverCommand: process.execPath,
      serverArgs: [script],
    },
    {
      diagnosticsTimeoutMs: options.diagnosticsTimeoutMs ?? 10_000,
      requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    },
  );

const writeSource = (name: string): string => {
  const file = join(makeTempDir(), name);
  writeFileSync(file, 'const value = 1;\n', 'utf8');
  return file;
};

test('配置的 LSP 端口并发首用只启动一个进程，关闭后可重新建立会话', async () => {
  const workspaceRoot = makeTempDir();
  const starts = join(workspaceRoot, 'starts.txt');
  const script = writeScript(`
import { appendFileSync } from 'node:fs';
appendFileSync(process.argv[2], '1');
${ADAPTER_FIXTURE}
`);
  const serverArgs = [script, starts];
  const port = new LspInstaller().assemble({
    workspaceRoot,
    lspServer: { serverCommand: process.execPath, serverArgs },
  }, runtimeLimits.resolve().lsp);
  assert.ok(port?.symbols && port.diagnostics && port.workspaceSymbols && port.codeActions);
  // 宿主改动原始参数数组不应影响稍后启动的服务。
  serverArgs.length = 0;
  const file = join(workspaceRoot, 'probe.ts');
  writeFileSync(file, 'const probe = 1;\n', 'utf8');
  try {
    assert.equal(port.ready, false);
    await port.shutdown();
    assert.equal(existsSync(starts), false);
    const [definition, references, hover] = await Promise.all([
      port.definition(file, 1, 1), port.references(file, 1, 1), port.hover(file, 1, 1),
    ]);
    assert.equal(port.ready, true);
    assert.ok(definition[0]);
    assert.equal(definition[0].uri, LspUri.uriToFile('file:///repo/def.ts'));
    assert.equal(references.length, 2);
    assert.equal(hover, 'hover: ' + LspUri.fileToUri(file));
    assert.equal((await port.symbols(file))[0]?.name, 'Root');
    assert.equal((await port.codeActions(file, definition[0].range))[0]?.title, 'apply fix');
    assert.equal(readFileSync(starts, 'utf8'), '1');

    await Promise.all([port.shutdown(), port.shutdown()]);
    assert.equal(port.ready, false);
    assert.equal((await port.diagnostics(file)).status, 'fresh');
    assert.equal((await port.workspaceSymbols('reopened'))[0]?.name, 'ws-reopened');
    assert.equal(readFileSync(starts, 'utf8'), '11');
  } finally {
    await port.shutdown();
  }
  assert.equal(port.ready, false);
});

test('LspProcessAdapter：省略启动参数和超时时，启动失败按空参数收尾', async () => {
  const dir = makeTempDir();
  const serverCommand = join(dir, 'missing-language-server');
  const adapter = new LspProcessAdapter({ serverCommand, rootUri: LspUri.fileToUri(dir) });
  try {
    await assert.rejects(adapter.workspaceSymbols('missing'));
    const [command, args] = vi.mocked(spawn).mock.calls.at(-1)!;
    assert.equal(command, serverCommand);
    assert.deepEqual(args, []);
  } finally {
    await adapter.shutdown();
  }
});

test('LspProcessAdapter：导航 / 悬停 / 符号 / 代码操作全链路', async () => {
  const script = writeScript(ADAPTER_FIXTURE);
  const adapter = adapterOf(script, []);
  const file = writeSource('sample.ts');
  assert.equal(adapter.name, 'lsp-process');
  assert.equal(adapter.ready, false);

  const definitions = await adapter.definition(file, 1, 1);
  assert.equal(adapter.ready, true);
  assert.equal(definitions[0]?.uri, LspUri.uriToFile('file:///repo/def.ts'));
  assert.deepEqual(definitions[0]?.range.start, { line: 1, character: 1 });

  const references = await adapter.references(file, 2, 2);
  assert.equal(references.length, 2);
  const hover = await adapter.hover(file, 1, 1);
  assert.match(hover ?? '', /^hover: file:\/\//u);

  const symbols = await adapter.symbols(file);
  assert.equal(symbols[0]?.name, 'Root');
  assert.equal(symbols[1]?.name, '  child');

  const workspace = await adapter.workspaceSymbols('kernel');
  assert.equal(workspace[0]?.name, 'ws-kernel');
  assert.equal(workspace[0]?.container, 'mod');

  const actions = await adapter.codeActions(file, {
    start: { line: 1, character: 1 },
    end: { line: 1, character: 3 },
  });
  assert.equal(actions[0]?.title, 'apply fix');
  assert.equal(actions[0]?.edits[0]?.newText, 'FIX');

  await adapter.shutdown();
  assert.equal(adapter.ready, false);
  await adapter.shutdown();
});

test('LspProcessAdapter：诊断 fresh（didOpen 推送）与 stale（无推送）', async () => {
  const script = writeScript(ADAPTER_FIXTURE);
  const adapter = adapterOf(script, [], { diagnosticsTimeoutMs: 300 });
  const file = writeSource('diag.ts');
  const fresh = await adapter.diagnostics(file);
  assert.equal(fresh.status, 'fresh');
  assert.equal(fresh.diagnostics.length, 1);
  assert.equal(fresh.diagnostics[0]?.message, 'fresh diagnostic');

  const again = await adapter.diagnostics(file);
  assert.equal(again.status, 'fresh');
  assert.equal(again.diagnostics[0]?.message, 'changed diagnostic');

  const silent = join(makeTempDir(), 'nopublish.ts');
  writeFileSync(silent, 'let x = 1;\n', 'utf8');
  const stale = await adapter.diagnostics(silent);
  assert.equal(stale.status, 'stale');
  assert.deepEqual(stale.diagnostics, []);
  await adapter.shutdown();
});

test('LspProcessAdapter：读不到的源文件仍发空文本 didOpen；崩溃后拒绝复用', async () => {
  const script = writeScript(ADAPTER_FIXTURE);
  const adapter = adapterOf(script, []);
  const missing = join(makeTempDir(), 'missing.ts');
  const definitions = await adapter.definition(missing, 1, 1);
  assert.equal(definitions.length, 1);
  await adapter.shutdown();

  const crashScript = writeScript(`
let buffer = Buffer.alloc(0);
const write = (message) => {
  const payload = Buffer.from(JSON.stringify(message));
  process.stdout.write('Content-Length: ' + payload.length + '\\r\\n\\r\\n');
  process.stdout.write(payload);
};
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf('\\r\\n\\r\\n');
    if (end === -1) return;
    const match = /Content-Length:\\s*(\\d+)/i.exec(buffer.subarray(0, end).toString());
    if (match === null) { buffer = buffer.subarray(1); continue; }
    const start = end + 4;
    const length = Number(match[1]);
    if (buffer.length < start + length) return;
    const message = JSON.parse(buffer.subarray(start, start + length).toString());
    buffer = buffer.subarray(start + length);
    if (message.method === 'initialize') {
      write({ jsonrpc: '2.0', id: message.id, result: {} });
    } else if (message.method === 'textDocument/definition') {
      process.exit(1);
    } else if (message.id !== undefined) {
      write({ jsonrpc: '2.0', id: message.id, result: null });
    }
  }
});
`);
  const crashing = adapterOf(crashScript, []);
  const file = writeSource('crash.ts');
  await assert.rejects(crashing.definition(file, 1, 1), /LSP 子进程已退出/u);
  await assert.rejects(crashing.definition(file, 1, 1), /LSP 会话已终止/u);
  await crashing.shutdown();
});
