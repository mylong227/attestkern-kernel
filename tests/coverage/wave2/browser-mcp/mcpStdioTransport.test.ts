/**
 * `McpStdioTransport` 覆盖率补测（wave2 / browser-mcp）。
 *
 * `node:child_process.spawn` 与 `node:readline.createInterface` 都被进程内桩替换：
 * 关闭时只观察宿主的 killPid 调用，并检查整个测试期间没有运行同步系统命令。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeStream {
    public readonly handlers = new Map<string, ((argument: unknown) => void)[]>();
    public readonly written: string[] = [];
    public writable = true;

    public on(event: string, handler: (argument: unknown) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }

    public emit(event: string, argument?: unknown): void {
      for (const handler of this.handlers.get(event) ?? []) handler(argument);
    }

    public write(line: string): boolean {
      this.written.push(line);
      return true;
    }
  }

  class FakeChild {
    public stdout: FakeStream | null = new FakeStream();
    public stdin: FakeStream | null = new FakeStream();
    public stderr: FakeStream | null = new FakeStream();
    public pid: number | undefined = 4_321;
    public killed = 0;
    public readonly handlers = new Map<string, ((argument: unknown) => void)[]>();

    public kill(): void {
      this.killed += 1;
    }

    public on(event: string, handler: (argument: unknown) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }

    public emit(event: string, argument?: unknown): void {
      for (const handler of this.handlers.get(event) ?? []) handler(argument);
    }
  }

  class FakeReader {
    public closeCalls = 0;
    public lineHandler: ((line: string) => void) | undefined;
    public readonly options: unknown;
    public readonly onCalls: string[] = [];

    public constructor(options: unknown) {
      this.options = options;
    }

    public on(event: string, handler: (line: string) => void): void {
      this.onCalls.push(event);
      if (event === 'line') this.lineHandler = handler;
    }

    public close(): void {
      this.closeCalls += 1;
    }
  }

  const state = {
    nextChild: undefined as FakeChild | undefined,
    children: [] as FakeChild[],
    spawnCalls: [] as { readonly command: string; readonly args: readonly string[]; readonly options: unknown }[],
    readers: [] as FakeReader[],
  };

  const spawn = (command: string, args: readonly string[], options: unknown): FakeChild => {
    state.spawnCalls.push({ command, args, options });
    const child = state.nextChild ?? new FakeChild();
    state.children.push(child);
    return child;
  };

  const createInterface = (options: unknown): FakeReader => {
    const reader = new FakeReader(options);
    state.readers.push(reader);
    return reader;
  };

  return { FakeChild, FakeStream, FakeReader, state, spawn, createInterface, execFileSync: vi.fn() };
});

vi.mock('node:child_process', () => ({ spawn: mocks.spawn, execFileSync: mocks.execFileSync }));
vi.mock('node:readline', () => ({ createInterface: mocks.createInterface }));

import { McpStdioTransport } from '../../../../src/protocols/mcp/mcpStdioTransport.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const transport = new McpStdioTransport(testHost);

afterEach(() => {
  const commands = mocks.execFileSync.mock.calls.length;
  mocks.execFileSync.mockClear();
  vi.restoreAllMocks();
  mocks.state.nextChild = undefined;
  mocks.state.children = [];
  mocks.state.spawnCalls = [];
  mocks.state.readers = [];
  assert.equal(commands, 0);
});

const freshChildOf = (): InstanceType<typeof mocks.FakeChild> => {
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  return child;
};

test('launch：spawn 参数 / 行式传输往返 / stdin 不可写时丢弃', () => {
  const child = freshChildOf();
  const handle = transport.launch({
    command: 'node',
    args: ['server.js'],
    env: { TOKEN: 'x' },
    cwd: '/tmp/mcp',
  });

  const spawnCall = mocks.state.spawnCalls[0];
  assert.equal(spawnCall?.command, 'node');
  assert.deepEqual(spawnCall?.args, ['server.js']);
  const options = spawnCall?.options as {
    readonly stdio: readonly string[];
    readonly cwd: string;
    readonly env: Record<string, string | undefined>;
  };
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(options.cwd, '/tmp/mcp');
  assert.equal(options.env['TOKEN'], 'x');

  const reader = mocks.state.readers[0];
  assert.deepEqual(reader?.options, { input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
  assert.deepEqual(reader?.onCalls, ['line']);

  const received: unknown[] = [];
  handle.transport.onMessage((message) => {
    received.push(message);
  });
  reader?.lineHandler?.('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.equal(received.length, 1);

  handle.transport.send({ jsonrpc: '2.0', method: 'notify' });
  assert.match(child.stdin?.written[0] ?? '', /"method":"notify"/u);

  if (child.stdin !== null) child.stdin.writable = false;
  handle.transport.send({ jsonrpc: '2.0', method: 'dropped' });
  assert.equal(child.stdin?.written.length, 1);
});

test('launch：坏帧 / 空行 / 超长帧按行传输语义处理', () => {
  const child = freshChildOf();
  const handle = transport.launch({ command: 'node' });
  const reader = mocks.state.readers[0];
  const received: unknown[] = [];
  handle.transport.onMessage((message) => {
    received.push(message);
  });

  reader?.lineHandler?.('   ');
  reader?.lineHandler?.('not-json');
  assert.deepEqual(received, []);

  const gone: string[] = [];
  handle.transport.setOnAllClientsGone?.(() => {
    gone.push('eof');
  });
  reader?.lineHandler?.('x'.repeat(8 * 1024 * 1024 + 1));
  assert.deepEqual(gone, ['eof']);
  assert.equal(child.killed, 0);
});

test('launch：stdout / stdin 管道为空时拒绝启动', () => {
  const child = freshChildOf();
  child.stdout = null;
  mocks.state.nextChild = child;
  assert.throws(() => transport.launch({ command: 'node' }), /stdio 管道不可用/u);

  const noStdin = freshChildOf();
  noStdin.stdin = null;
  mocks.state.nextChild = noStdin;
  assert.throws(() => transport.launch({ command: 'node' }), /stdio 管道不可用/u);
});

test('launch：stderr 为 null 时跳过排水；有 stderr 时消费数据与错误', () => {
  const quiet = freshChildOf();
  quiet.stderr = null;
  const handle = transport.launch({ command: 'node' });
  assert.equal(handle.process, quiet);

  const noisy = freshChildOf();
  transport.launch({ command: 'node' });
  noisy.stderr?.emit('data', Buffer.from('  log line  '));
  noisy.stderr?.emit('data', Buffer.from('   '));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  noisy.stdin?.emit('error', new Error('EPIPE'));
  noisy.stderr?.emit('error', new Error('stderr-broken'));
  warn.mockRestore();
  assert.notEqual(noisy.stderr, null);
});

test('failureOf：spawn error 与提前 exit 都会拒绝 failure', async () => {
  const errorChild = freshChildOf();
  const errored = transport.launch({ command: 'node' });
  errorChild.emit('error', new Error('spawn-ENOENT'));
  await assert.rejects(errored.failure, /spawn-ENOENT/u);

  const exitChild = freshChildOf();
  const exited = transport.launch({ command: 'node' });
  exitChild.emit('exit', 7);
  await assert.rejects(exited.failure, /代码 7/u);
});

test('close：有 pid 走树杀，无 pid 走 child.kill，并关闭 readline', () => {
  const killPid = vi.spyOn(testHost.processes, 'killPid').mockImplementation(() => undefined);
  const treeChild = freshChildOf();
  const treeHandle = transport.launch({ command: 'node' });
  treeHandle.close();
  assert.equal(killPid.mock.calls[0]?.[0], 4_321);
  assert.equal(mocks.state.readers[0]?.closeCalls, 1);

  const orphan = freshChildOf();
  orphan.pid = undefined;
  const orphanHandle = transport.launch({ command: 'node' });
  orphanHandle.close();
  assert.equal(orphan.killed, 1);
  assert.equal(treeChild.killed, 0);
});
