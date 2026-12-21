/**
 * `ChromeProcess` 覆盖率补测（wave2 / browser-mcp）。
 *
 * `node:child_process.spawn` / `execFileSync` 被进程内桩替换：
 * 不启动真实 Chromium；DevTools 端点用临时目录里的 `DevToolsActivePort` 文件模拟。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  class FakeStream {
    public readonly handlers = new Map<string, ((argument: unknown) => void)[]>();
    public destroyed = 0;
    public destroyThrows = false;

    public on(event: string, handler: (argument: unknown) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }

    public once(event: string, handler: (argument: unknown) => void): void {
      this.on(event, handler);
    }

    public removeListener(event: string, handler: (argument: unknown) => void): void {
      const list = (this.handlers.get(event) ?? []).filter((item) => item !== handler);
      this.handlers.set(event, list);
    }

    public emit(event: string, argument?: unknown): void {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(argument);
    }

    public destroy(): void {
      this.destroyed += 1;
      if (this.destroyThrows) throw new Error('stream-already-closed');
    }
  }

  class FakeChild {
    public stdout = new FakeStream();
    public stderr = new FakeStream();
    public readonly handlers = new Map<string, ((argument: unknown) => void)[]>();
    public killed = 0;
    public unrefCalls = 0;
    public killThrows = false;

    public on(event: string, handler: (argument: unknown) => void): void {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    }

    public once(event: string, handler: (argument: unknown) => void): void {
      this.on(event, handler);
    }

    public removeListener(event: string, handler: (argument: unknown) => void): void {
      const list = (this.handlers.get(event) ?? []).filter((item) => item !== handler);
      this.handlers.set(event, list);
    }

    public emit(event: string, argument?: unknown): void {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(argument);
    }

    public kill(): void {
      this.killed += 1;
      if (this.killThrows) throw new Error('process-already-exited');
    }

    public unref(): void {
      this.unrefCalls += 1;
    }
  }

  interface SpawnCall {
    readonly executable: string;
    readonly args: readonly string[];
    readonly options: unknown;
  }

  const state = {
    nextChild: undefined as FakeChild | undefined,
    children: [] as FakeChild[],
    spawnCalls: [] as SpawnCall[],
    execReturns: '' as string,
    execThrows: false,
    onSpawn: undefined as ((child: FakeChild) => void) | undefined,
  };

  const spawn = (executable: string, args: readonly string[], options: unknown): FakeChild => {
    state.spawnCalls.push({ executable, args, options });
    const child = state.nextChild ?? new FakeChild();
    state.children.push(child);
    state.onSpawn?.(child);
    return child;
  };

  const execFileSync = (): string => {
    if (state.execThrows) throw new Error('powershell-unavailable');
    return state.execReturns;
  };

  return { FakeChild, FakeStream, state, spawn, execFileSync };
});

vi.mock('node:child_process', () => ({
  spawn: mocks.spawn,
  execFileSync: mocks.execFileSync,
}));

import { ChromeProcess } from '../../../../src/kernel/adapters/browser/chromeProcess.ts';
import { ProcessTreeKiller } from '../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts';

const roots: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-f-'));
  roots.push(dir);
  return dir;
};

const endpointFile = (dir: string): string => join(dir, 'DevToolsActivePort');

const writeEndpoint = (dir: string, content: string): void => {
  writeFileSync(endpointFile(dir), content);
};

afterEach(() => {
  vi.restoreAllMocks();
  mocks.state.nextChild = undefined;
  mocks.state.children = [];
  mocks.state.spawnCalls = [];
  mocks.state.execReturns = '';
  mocks.state.execThrows = false;
  mocks.state.onSpawn = undefined;
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('launch：DevToolsActivePort 就绪时返回端点并 detach 子进程', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9333\n/devtools/browser/uuid-1\n');
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  const chrome = new ChromeProcess({ executable: 'C:/chrome.exe', userDataDir: dir });

  const result = await chrome.launch();
  assert.deepEqual(result, {
    webSocketUrl: 'ws://127.0.0.1:9333/devtools/browser/uuid-1',
    port: 9_333,
  });
  const call = mocks.state.spawnCalls[0];
  assert.equal(call?.executable, 'C:/chrome.exe');
  assert.ok(call?.args.includes(`--user-data-dir=${dir}`));
  assert.equal(call?.args.at(-1), 'about:blank');
  const options = call?.options as { readonly stdio: readonly string[]; readonly env: unknown };
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
  // CR P2：环境改为白名单后不再继承完整 process.env，但必须仍是对象。
  assert.equal(typeof options.env, 'object');
  assert.equal(child.stdout.destroyed, 1);
  assert.equal(child.stderr.destroyed, 1);
  assert.equal(child.unrefCalls, 1);

  assert.equal(await chrome.launch(), result, 'launch 幂等');
  assert.equal(mocks.state.spawnCalls.length, 1);

  chrome.kill();
  chrome.kill();
  assert.equal(child.killed, 1);
});

test('launch：端口文件缺第二行 / 相对路径 / 第二行无前导斜杠', async () => {
  for (const content of ['9400', '9400\n']) {
    const bare = tempDir();
    writeEndpoint(bare, content);
    const bareChrome = new ChromeProcess({ executable: 'chrome', userDataDir: bare });
    try {
      assert.deepEqual(await bareChrome.launch(), {
        webSocketUrl: 'ws://127.0.0.1:9400/devtools/browser',
        port: 9_400,
      });
    } finally {
      bareChrome.kill();
    }
  }

  const relative = tempDir();
  writeEndpoint(relative, '9401\ndevtools/browser/uuid-2\n');
  const relativeChrome = new ChromeProcess({ executable: 'chrome', userDataDir: relative });
  assert.deepEqual(await relativeChrome.launch(), {
    webSocketUrl: 'ws://127.0.0.1:9401/devtools/browser/uuid-2',
    port: 9_401,
  });
  relativeChrome.kill();
});

test('launch：stderr 快路径解析端点（含非法 ws 地址被忽略）', async () => {
  const dir = tempDir();
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.onSpawn = (spawned) => {
    setTimeout(() => {
      spawned.stderr.emit('data', Buffer.from('DevTools listening on ws://bad\n'));
      spawned.stderr.emit('data', Buffer.from('DevTools listening on ws://127.0.0.1:0/devtools/browser/zero\n'));
      spawned.stderr.emit('data', Buffer.from('DevTools listening on ws://127.0.0.1:9500/devtools/browser/x\n'));
    }, 5);
  };
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 5_000,
  });
  const result = await chrome.launch();
  assert.equal(result.port, 9_500);
  assert.equal(result.webSocketUrl, 'ws://127.0.0.1:9500/devtools/browser/x');
  chrome.kill();
});

test('launch：端口文件非法时继续轮询直到出现合法内容', async () => {
  const dir = tempDir();
  writeEndpoint(dir, 'not-a-port\nwhatever\n');
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.onSpawn = () => {
    setTimeout(() => {
      writeEndpoint(dir, '9600\n/devtools/browser/late\n');
    }, 20);
  };
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 5_000,
  });
  const result = await chrome.launch();
  assert.equal(result.port, 9_600);
  chrome.kill();
});

test('launch：启动器提前退出后在宽限期内等到端点', async () => {
  const dir = tempDir();
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.onSpawn = (spawned) => {
    queueMicrotask(() => spawned.emit('exit', 0));
    setTimeout(() => {
      writeEndpoint(dir, '9700\n/devtools/browser/grace\n');
    }, 150);
  };
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 5_000,
  });
  const result = await chrome.launch();
  assert.equal(result.port, 9_700);
  chrome.kill();
});

test('launch：启动器提前退出且宽限期无端点时报出 stderr 尾部', async () => {
  const dir = tempDir();
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.onSpawn = (spawned) => {
    setTimeout(() => {
      spawned.stderr.emit('data', Buffer.from('crash-line-1\ncrash-line-2\n'));
      spawned.emit('exit', 1);
    }, 5);
  };
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 5_000,
  });
  await assert.rejects(chrome.launch(), /浏览器进程提前退出（code=1）.*crash-line-1/u);
  assert.equal(child.killed, 1, '失败必须就地回收子进程');
});

test('launch：超时无端点时报超时并回收；spawn 错误优先报启动失败', async () => {
  const dir = tempDir();
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 120,
  });
  await assert.rejects(chrome.launch(), /未在 120ms 内上报 DevTools 端点/u);
  assert.equal(child.killed, 1);

  const errorDir = tempDir();
  const errorChild = new mocks.FakeChild();
  mocks.state.nextChild = errorChild;
  mocks.state.onSpawn = (spawned) => {
    setTimeout(() => spawned.emit('error', new Error('ENOENT')), 5);
  };
  const errorChrome = new ChromeProcess({
    executable: 'missing',
    userDataDir: errorDir,
    launchTimeoutMs: 5_000,
  });
  await assert.rejects(errorChrome.launch(), /浏览器进程启动失败: ENOENT/u);
});

test('launch：启动中重复调用立即拒绝；长 stderr 被有界截断', async () => {
  const dir = tempDir();
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.onSpawn = (spawned) => {
    setTimeout(() => {
      spawned.stderr.emit('data', Buffer.from(`${'x'.repeat(70_000)}\npartial`));
      writeEndpoint(dir, '9800\n/devtools/browser/long\n');
    }, 30);
  };
  const chrome = new ChromeProcess({
    executable: 'chrome',
    userDataDir: dir,
    launchTimeoutMs: 5_000,
  });
  const first = chrome.launch();
  await assert.rejects(chrome.launch(), /浏览器已在启动中/u);
  const result = await first;
  assert.equal(result.port, 9_800);
  chrome.kill();
});

test('kill：win32 上按 user-data-dir 扫出真浏览器并树杀', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9900\n/devtools/browser/kill\n');
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  mocks.state.execReturns = JSON.stringify({
    ProcessId: 7_777,
    CommandLine: `chrome.exe --user-data-dir=${dir} --type=browser`,
  });
  const killPid = vi.spyOn(ProcessTreeKiller, 'killPid').mockImplementation(() => undefined);
  const chrome = new ChromeProcess({ executable: 'C:/chrome.exe', userDataDir: dir });
  await chrome.launch();
  chrome.kill();

  if (process.platform === 'win32') {
    assert.deepEqual(killPid.mock.calls[0], [7_777]);
  }
  assert.equal(child.killed, 1);
});

test('kill：进程枚举失败时静默（收尾尽力而为）', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9901\n/devtools/browser/kill\n');
  mocks.state.nextChild = new mocks.FakeChild();
  const chrome = new ChromeProcess({ executable: 'C:/chrome.exe', userDataDir: dir });
  await chrome.launch();
  mocks.state.execThrows = true;
  chrome.kill();
  assert.equal(mocks.state.spawnCalls.length, 1);
});

test('launch：端口路径是目录（读取抛错）时继续轮询', async () => {
  const dir = tempDir();
  mkdirSync(endpointFile(dir));
  mocks.state.nextChild = new mocks.FakeChild();
  mocks.state.onSpawn = () => {
    setTimeout(() => {
      rmSync(endpointFile(dir), { recursive: true, force: true });
      writeEndpoint(dir, '9650\n/devtools/browser/unblocked\n');
    }, 20);
  };
  const chrome = new ChromeProcess({ executable: 'chrome', userDataDir: dir, launchTimeoutMs: 5_000 });
  const result = await chrome.launch();
  assert.equal(result.port, 9_650);
  chrome.kill();
});

test('launch：stderr 多行与空行进入有界尾缓冲', async () => {
  const dir = tempDir();
  mocks.state.nextChild = new mocks.FakeChild();
  mocks.state.onSpawn = (spawned) => {
    setTimeout(() => {
      const lines = Array.from({ length: 14 }, (_unused, index) => `line-${String(index)}`);
      lines.splice(3, 0, '   ');
      spawned.stderr.emit('data', Buffer.from(`${lines.join('\n')}\n`));
      writeEndpoint(dir, '9620\n/devtools/browser/tail\n');
    }, 5);
  };
  const chrome = new ChromeProcess({ executable: 'chrome', userDataDir: dir, launchTimeoutMs: 5_000 });
  const result = await chrome.launch();
  assert.equal(result.port, 9_620);
  chrome.kill();
});

test('进程退出钩子：调用时 kill 并摘除监听', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9670\n/devtools/browser/hook\n');
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  const once = vi.spyOn(process, 'once');
  const chrome = new ChromeProcess({ executable: 'chrome', userDataDir: dir });
  await chrome.launch();

  const hook = once.mock.calls.filter((call) => call[0] === 'exit').at(-1)?.[1] as
    | (() => void)
    | undefined;
  assert.ok(hook !== undefined);
  hook?.();
  assert.equal(child.killed, 1);

  chrome.kill();
  assert.equal(child.killed, 1);
});

test('kill：流销毁 / child.kill 抛错都被吞掉（尽力而为）', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9680\n/devtools/browser/catch\n');
  const child = new mocks.FakeChild();
  mocks.state.nextChild = child;
  const chrome = new ChromeProcess({ executable: 'chrome', userDataDir: dir });
  await chrome.launch();
  child.stdout.destroyThrows = true;
  child.stderr.destroyThrows = true;
  child.killThrows = true;
  chrome.kill();
  assert.equal(child.killed, 1);
});

test('launch：detach 时流已关闭导致的销毁异常被吞掉', async () => {
  const dir = tempDir();
  writeEndpoint(dir, '9690\n/devtools/browser/detach\n');
  const child = new mocks.FakeChild();
  child.stdout.destroyThrows = true;
  mocks.state.nextChild = child;
  const chrome = new ChromeProcess({ executable: 'chrome', userDataDir: dir });
  const result = await chrome.launch();
  assert.equal(result.port, 9_690);
  chrome.kill();
});
