import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { PathBinaryResolver } from '../../../../src/kernel/adapters/media/pathBinaryResolver.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { WorkerSpawnSpecBuilder } from '../../../../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts';
import { CliWorker } from '../../../../src/kernel/worker/cliWorker.ts';
import { WindowsShim } from '../../../../src/kernel/worker/windowsShim.ts';
import { ProcessPlatform, TempWorkspace } from '../../wave4/sandbox/sandboxTestKit.ts';

const windowsShim = new WindowsShim();

// 只替代 Windows 专有的 where.exe 查询。垫片、入口文件和 Node 子进程均使用当前主机。
const where = vi.hoisted(() => vi.fn<() => string>());
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(), execFileSync: where,
}));

const temp = new TempWorkspace();
let root: string;
beforeEach(() => { root = temp.create('command'); });
afterEach(() => { where.mockReset(); temp.cleanup(); });

class WindowsCommand {
  private constructor() {}

  public static withPlatform<T>(run: () => T): T {
    const restore = ProcessPlatform.override('win32');
    try { return run(); } finally { restore(); }
  }

  public static run(command: string, task: string) {
    const worker = new CliWorker({ name: 'shim', command, shell: true, args: (value) => [value] });
    return WindowsCommand.withPlatform(() => worker.run({ task, workspaceRoot: root }));
  }
}

test('批处理的相对入口按垫片目录解析，空格和标点作为单个实参传递', async () => {
  const task = 'two words & "quoted" %value%';
  const entry = temp.file(root, 'cli entry.cjs', 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const shim = temp.file(root, 'tool.CMD', [
    'SET "Node=node.exe"', 'SET "Entry=cli entry.cjs"', '"%NODE%" "%ENTRY%" %*',
    'IF EXIST "alternative.js" %*', 'FOR %i IN (a) DO echo %*',
  ].join('\r\n'));
  const result = await WindowsCommand.run(shim, task);
  assert.equal(result.ok, true, result.output);
  assert.equal(result.output, JSON.stringify([task]));
  WindowsCommand.withPlatform(() => {
    assert.equal(windowsShim.isBatch(shim), true);
    assert.deepEqual(windowsShim.resolve(shim), { command: process.execPath, argsPrefix: [entry] });
  });
  assert.equal(where.mock.calls.length, 0);
});

test.each(['@echo off', '"node" "missing.mjs" %*', '"node" "other.txt" %*', '"node" "%MISSING%" %*'])(
  '无法确认 JS 入口时拒绝执行批处理并缓存失败结果 %s', async (body) => {
    const shim = temp.file(root, 'unsafe.bat', body);
    temp.file(root, 'other.txt');
    const result = await WindowsCommand.run(shim, 'task');
    assert.equal(result.ok, false);
    assert.match(result.output, /无法安全解析 Windows 批处理命令/u);
    assert.equal(WindowsCommand.withPlatform(() => windowsShim.resolve(shim)), undefined);
  },
);

test('只接受已知后缀，拒绝以命令文件命名的目录和不可定位的命令', () => {
  const directory = join(root, 'folder.cmd');
  mkdirSync(directory);
  const unknown = temp.file(root, 'script.txt');
  const absent = join(root, 'absent');
  where.mockImplementation(() => { throw new Error('command not found'); });
  WindowsCommand.withPlatform(() => {
    assert.equal(windowsShim.resolve(directory), undefined);
    assert.equal(windowsShim.resolve(unknown), undefined);
    assert.equal(windowsShim.isBatch(unknown), false);
    assert.equal(windowsShim.resolve(absent), undefined);
    assert.equal(windowsShim.isBatch(absent), false);
    assert.equal(windowsShim.resolve(absent), undefined);
  });
  assert.equal(where.mock.calls.length, 2);
});

test('命令查询优先选宿主，只有批处理时才解析绝对入口，空查询不补造文件', () => {
  const entry = temp.file(root, 'entry.mjs');
  const shim = temp.file(root, 'tool.cmd', '"node" "' + entry + '" %*');
  const host = temp.file(root, 'tool.COM');
  where.mockReturnValueOnce([shim, host].join('\r\n'))
    .mockReturnValueOnce(['', entry, ' ' + shim + ' ', ''].join('\n')).mockReturnValue('');
  WindowsCommand.withPlatform(() => {
    assert.deepEqual(windowsShim.resolve(join(root, 'both')), { command: host, argsPrefix: [] });
    assert.deepEqual(windowsShim.resolve(join(root, 'batch')), { command: process.execPath, argsPrefix: [entry] });
    assert.equal(windowsShim.resolve(join(root, 'empty')), undefined);
    assert.equal(windowsShim.isBatch(host), false);
  });
  assert.equal(where.mock.calls.length, 3);
});

test('显式工具目录优先于 PATH，同目录按 Windows 扩展名顺序选择', () => {
  const extra = temp.create('extra');
  const batch = temp.file(extra, 'demo.bat');
  const executable = temp.file(root, 'demo.exe');
  const command = temp.file(root, 'demo.cmd');
  const resolver = WindowsCommand.withPlatform(() => PathBinaryResolver.forEnvironment({ PATH: root }, [extra]));
  assert.deepEqual(resolver.candidates('demo'), [batch, executable, command]);
  assert.equal(resolver.resolve(executable), executable);
});

test.each([{}, { ComSpec: 'custom-cmd.exe' }])('插件的命令包装保留双引号和解释器配置 %o', (env) => {
  const spec = WindowsCommand.withPlatform(() => KernelEnv.withSnapshot(env, () => new WorkerSpawnSpecBuilder().build({
    pluginName: 'test', session: 's', workerEntry: 'worker "with spaces".mjs', entryPath: join(root, 'plugin.mjs'),
    sandbox: { name: 'capture', check: async () => ({ allowed: true }), wrapCommand: (cmd) => cmd },
  })));
  assert.equal(spec.bin, env.ComSpec ?? 'cmd.exe');
  assert.equal(spec.verbatim, true);
  assert.deepEqual(spec.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.ok(spec.args[3]?.endsWith('"worker ""with spaces"".mjs" "--plugin-worker"'));
});
