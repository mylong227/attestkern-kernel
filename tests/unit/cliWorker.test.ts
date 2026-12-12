/**
 * `CliWorker` 判据（R27 应用侧收编轮）：真实 spawn 覆盖六条终止路径。
 *
 * 为什么用真子进程而不是 fake spawn：`ProcessTreeKiller`、shell 注入面解析与
 * stdout/stderr 合并都发生在 spawn 边界之后——桩掉 `spawn` 会把「进程树真的被终结」
 * 与「输出真的超上限」一起桩掉。本文件因此用当前 Node 解释器执行小脚本，离线且 hermetic。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CliWorker } from '../../src/kernel/worker/cliWorker.ts';
import type { CliWorkerOptions } from '../../src/kernel/worker/cliWorker.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';

/** 输出缓冲上限（与实现同口径：32 MiB）——超限判据要真的越过它。 */
const OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

/** 在临时工作区里跑一段内联 Node 脚本的 worker。 */
const nodeWorkerOf = (script: string, options: Partial<CliWorkerOptions> = {}): CliWorker =>
  new CliWorker({
    name: 'judge',
    command: process.execPath,
    args: () => ['-e', script],
    ...options,
  });

/** 建一个临时工作区。 */
const makeWorkspace = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cli-worker-'));

/**
 * 删除临时工作区（重试窗口）。
 *
 * 超时/取消路径刚发起进程树终止（`taskkill` 异步），子进程句柄可能还占用工作目录几百毫秒；
 * Windows 上直接 `rmSync` 会 EPERM。重试是收尾容忍，不改变任何判据语义。
 */
const removeWorkspace = async (workspace: string): Promise<void> => {
  await rm(workspace, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
};

test('CliWorker：正常输出（stdout + stderr 合并）且 name 即注册键', async () => {
  const workspace = makeWorkspace();
  try {
    const worker = nodeWorkerOf('process.stdout.write("out"); process.stderr.write("err");');
    assert.equal(worker.name, 'judge');
    const result = await worker.run({ task: 't', workspaceRoot: workspace });
    assert.equal(result.ok, true);
    assert.equal(result.output, 'outerr');
    assert.ok(result.durationMs >= 0);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：非零退出码如实回报（ok:false + 退出码文案）', async () => {
  const workspace = makeWorkspace();
  try {
    const result = await nodeWorkerOf('process.exit(3);').run({
      task: 't',
      workspaceRoot: workspace,
    });
    assert.equal(result.ok, false);
    assert.match(result.output, /退出码 3/u);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：超时终止整棵进程树并回报生效超时值', async () => {
  const workspace = makeWorkspace();
  try {
    const startedAt = Date.now();
    const result = await nodeWorkerOf('setTimeout(() => {}, 60_000);', { timeoutMs: 150 }).run({
      task: 't',
      workspaceRoot: workspace,
    });
    assert.equal(result.ok, false);
    assert.match(result.output, /超时（150ms）/u);
    // 真实终止：远早于「等子进程自然退出」的 60 秒。
    assert.ok(Date.now() - startedAt < 30_000);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：运行中取消与已取消信号都立即收尾', async () => {
  const workspace = makeWorkspace();
  try {
    const running = new AbortController();
    const timer = setTimeout(() => running.abort(), 80);
    const aborted = await nodeWorkerOf('setTimeout(() => {}, 60_000);').run({
      task: 't',
      workspaceRoot: workspace,
      signal: running.signal,
    });
    clearTimeout(timer);
    assert.equal(aborted.ok, false);
    assert.match(aborted.output, /已被取消/u);

    const preAborted = new AbortController();
    preAborted.abort();
    const immediate = await nodeWorkerOf('setTimeout(() => {}, 60_000);').run({
      task: 't',
      workspaceRoot: workspace,
      signal: preAborted.signal,
    });
    assert.equal(immediate.ok, false);
    assert.match(immediate.output, /已被取消/u);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：输出超过缓冲上限即终止并如实报上限字节数', async () => {
  const workspace = makeWorkspace();
  try {
    const result = await nodeWorkerOf(
      `process.stdout.write(Buffer.alloc(${String(OUTPUT_LIMIT_BYTES + 1)}));`,
    ).run({ task: 't', workspaceRoot: workspace });
    assert.equal(result.ok, false);
    assert.match(result.output, /输出超过上限 33554432 字节/u);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：spawn 失败走 error 事件（不挂起、不伪装成功）', async () => {
  const workspace = makeWorkspace();
  try {
    const worker = new CliWorker({
      name: 'missing',
      command: 'attestkern-kernel-not-a-real-binary-xyz',
      args: () => [],
    });
    const result = await worker.run({ task: 't', workspaceRoot: workspace });
    assert.equal(result.ok, false);
    assert.match(result.output, /ENOENT/u);
  } finally {
    await removeWorkspace(workspace);
  }
});

test('CliWorker：非法超时值（0 / NaN）回落默认上限而不是立即超时', async () => {
  const workspace = makeWorkspace();
  try {
    for (const timeoutMs of [0, Number.NaN]) {
      const result = await nodeWorkerOf('process.stdout.write("ok");', { timeoutMs }).run({
        task: 't',
        workspaceRoot: workspace,
      });
      assert.equal(result.ok, true);
      assert.equal(result.output, 'ok');
    }
  } finally {
    await removeWorkspace(workspace);
  }
});

// 条件跳过：仅 Windows 具备 CLI Worker 的垫片语义。
test.skipIf(process.platform !== 'win32')(
  'CliWorker：Windows .cmd 垫片解析为 node <entry.js>（任务文本不过 cmd 解析）',
  async () => {
    const workspace = makeWorkspace();
    try {
      const entry = join(workspace, 'entry.js');
      writeFileSync(entry, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n', 'utf8');
      const shim = join(workspace, 'fake-cli.cmd');
      writeFileSync(
        shim,
        [
          '@ECHO off',
          'SET "NODE_EXE=%~dp0\\node.exe"',
          'SET "ENTRY=%~dp0\\entry.js"',
          '"%NODE_EXE%" "%ENTRY%" %*',
          '',
        ].join('\n'),
        'utf8',
      );
      const worker = new CliWorker({
        name: 'shim',
        command: shim,
        args: (task) => [task],
        shell: true,
      });
      const result = await worker.run({ task: 'alpha & beta', workspaceRoot: workspace });
      assert.equal(result.ok, true);
      // 任务文本作为单个 argv 抵达：`&` 没有被解释成第二条命令。
      assert.deepEqual(JSON.parse(result.output), ['alpha & beta']);
    } finally {
      await removeWorkspace(workspace);
    }
  },
);

// 条件跳过：仅 Windows 具备 CLI Worker 的垫片语义。
test.skipIf(process.platform !== 'win32')(
  'CliWorker：无法安全解析的批处理命令 fail-closed（拒绝交给 cmd）',
  async () => {
    const workspace = makeWorkspace();
    try {
      const shim = join(workspace, 'unsafe-cli.cmd');
      writeFileSync(shim, ['@ECHO off', 'cmd /c "echo hi" %*', ''].join('\n'), 'utf8');
      const worker = new CliWorker({
        name: 'unsafe',
        command: shim,
        args: (task) => [task],
        shell: true,
      });
      const result = await worker.run({ task: 't', workspaceRoot: workspace });
      assert.equal(result.ok, false);
      assert.match(result.output, /无法安全解析 Windows 批处理命令/u);
    } finally {
      await removeWorkspace(workspace);
    }
  },
);

// 条件跳过：仅 Windows 具备 CLI Worker 的垫片语义。
test.skipIf(process.platform !== 'win32')(
  'CliWorker：shell:true 下的原生 .exe 直接 spawn（不经垫片解析）',
  async () => {
    const workspace = makeWorkspace();
    try {
      const worker = new CliWorker({
        name: 'exe',
        command: process.execPath,
        args: () => ['-e', 'process.stdout.write("direct");'],
        shell: true,
      });
      const result = await worker.run({ task: 't', workspaceRoot: workspace });
      assert.equal(result.ok, true);
      assert.equal(result.output, 'direct');
    } finally {
      await removeWorkspace(workspace);
    }
  },
);

test('CliWorker：子进程只拿白名单 + 显式 env（CR2 H2）', async () => {
  const workspace = makeWorkspace();
  try {
    const worker = nodeWorkerOf(
      'process.stdout.write(JSON.stringify({ secret: process.env.ATTESTKERN_TEST_SECRET ?? "absent", explicit: process.env.EXPLICIT_INJECTED ?? "absent" }))',
      { env: { EXPLICIT_INJECTED: 'ok' } },
    );
    const result = await KernelEnv.withSnapshot(
      { ...process.env, ATTESTKERN_TEST_SECRET: 'leak' },
      () => worker.run({ task: 't', workspaceRoot: workspace }),
    );
    const parsed = JSON.parse(result.output) as { secret: string; explicit: string };
    assert.equal(parsed.secret, 'absent', '宿主凭据不得继承给外部 harness');
    assert.equal(parsed.explicit, 'ok', '显式注入的 env 必须生效');
  } finally {
    await removeWorkspace(workspace);
  }
});
