/**
 * Wave2 / shell：`BackgroundJobRegistry` 的注册表语义。
 *
 * 判据口径：假子进程（EventEmitter）+ 临时工作区，**不 spawn 真实 shell、不发真实信号**。
 * 覆盖启动快照、退出/错误收敛、日志尾部（含 UTF-8 起点对齐）、kill 语义与容量淘汰。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  spawn: vi.fn(),
  failFstat: false,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: harness.spawn };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    fstatSync: (fd: number): ReturnType<typeof actual.fstatSync> => {
      if (harness.failFstat) {
        harness.failFstat = false;
        throw new Error('fstat boom');
      }
      return actual.fstatSync(fd);
    },
  };
});

const killHarness = vi.hoisted(() => ({ killPid: vi.fn() }));

vi.mock('../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts', () => ({
  ProcessTreeKiller: {
    kill: vi.fn(),
    killPid: killHarness.killPid,
  },
}));

const { BackgroundJobRegistry } = await import(
  '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts'
);

class FakeChild extends EventEmitter {
  public readonly pid: number | undefined;
  public readonly unref = vi.fn();

  public constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }
}

const children: FakeChild[] = [];

const rootOf = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cov-e-bgjob-'));

const roots: string[] = [];

beforeEach(() => {
  children.splice(0);
  killHarness.killPid.mockClear();
  harness.spawn.mockReset();
  harness.failFstat = false;
  harness.spawn.mockImplementation((_bin: string, _args: readonly string[]) => {
    const child = new FakeChild(4000 + children.length);
    children.push(child);
    return child;
  });
});

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const registryOf = (): { readonly root: string; readonly registry: InstanceType<typeof BackgroundJobRegistry> } => {
  const root = rootOf();
  roots.push(root);
  return { root, registry: new BackgroundJobRegistry(root) };
};

test('start：返回 running 快照、建日志文件、spawn 参数带 detached 与 logs fd', () => {
  const { root, registry } = registryOf();
  const job = registry.start('echo hi', { PATH: 'x' });
  assert.equal(job.id, 'bg-1');
  assert.equal(job.pid, 4000);
  assert.equal(job.command, 'echo hi');
  assert.equal(job.status, 'running');
  assert.equal(job.exitCode, null);
  assert.equal(job.logFile, join(root, '.attestkern', 'jobs', 'bg-1.log'));
  assert.equal(existsSync(job.logFile), true);
  assert.equal(readFileSync(job.logFile, 'utf8'), '');
  assert.equal(harness.spawn.mock.calls.length, 1);
  const options = harness.spawn.mock.calls[0]?.[2] as Record<string, unknown>;
  assert.equal(options['cwd'], root);
  assert.equal(options['detached'], true);
  assert.deepEqual(options['env'], { PATH: 'x' });
  assert.equal(children[0]?.unref.mock.calls.length, 1);
  assert.deepEqual(registry.list(), [job]);
  assert.deepEqual(registry.status('bg-1'), job);
  assert.equal(registry.status('nope'), undefined);
});

test('start：pid 缺失时仍登记（kill 返回 false）', () => {
  const { registry } = registryOf();
  harness.spawn.mockImplementation(() => {
    const child = new FakeChild(undefined);
    children.push(child);
    return child;
  });
  const job = registry.start('cmd', {});
  assert.equal(job.pid, undefined);
  assert.equal(registry.kill(job.id), false);
  assert.equal(killHarness.killPid.mock.calls.length, 0);
});

test('exit 事件：running → exited 并记录退出码；已 killed 的作业不被改写', () => {
  const { registry } = registryOf();
  const first = registry.start('a', {});
  const second = registry.start('b', {});
  children[0]?.emit('exit', 0);
  assert.equal(registry.status(first.id)?.status, 'exited');
  assert.equal(registry.status(first.id)?.exitCode, 0);
  registry.kill(second.id);
  assert.equal(registry.status(second.id)?.status, 'killed');
  children[1]?.emit('exit', 137);
  assert.equal(registry.status(second.id)?.status, 'killed');
  assert.equal(registry.status(second.id)?.exitCode, null);
});

test('error 事件：spawn 失败收敛为 exited/-1（不产生 unhandled error）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  children[0]?.emit('error', new Error('ENOENT'));
  assert.equal(registry.status(job.id)?.status, 'exited');
  assert.equal(registry.status(job.id)?.exitCode, -1);
});

test('spawn 抛错：start 向上抛且不登记半成品（fd 仍被关闭）', () => {
  const { root, registry } = registryOf();
  harness.spawn.mockImplementation(() => {
    throw new Error('EACCES');
  });
  assert.throws(() => registry.start('a', {}), /EACCES/u);
  assert.deepEqual(registry.list(), []);
  // 后续作业仍可正常启动（seq 已自增，证明无残留状态）。
  harness.spawn.mockImplementation(() => {
    const child = new FakeChild(4100);
    children.push(child);
    return child;
  });
  const next = registry.start('b', {});
  assert.equal(next.id, 'bg-2');
  assert.equal(next.logFile, join(root, '.attestkern', 'jobs', 'bg-2.log'));
});

test('kill：已知 pid 走进程树终止并置 killed；未知 id 返回 false', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  assert.equal(registry.kill(job.id), true);
  assert.equal(killHarness.killPid.mock.calls.length, 1);
  assert.equal(killHarness.killPid.mock.calls[0]?.[0], job.pid);
  assert.equal(registry.status(job.id)?.status, 'killed');
  assert.equal(registry.kill('bg-nope'), false);
});

test('output：未知 id → undefined；空日志 → 空串；cap<=0 收敛为 1 字节', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  assert.equal(registry.output('bg-nope', 100), undefined);
  assert.equal(registry.output(job.id, 100), '');
  appendFileSync(job.logFile, 'hello', 'utf8');
  assert.equal(registry.output(job.id, 100), 'hello');
  assert.equal(registry.output(job.id, 0), 'o');
  assert.equal(registry.output(job.id, -5), 'o');
});

test('output：尾部按字节截取时对齐 UTF-8 首字节（不产出 U+FFFD）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  appendFileSync(job.logFile, 'AA中文', 'utf8');
  const tail = registry.output(job.id, 3);
  assert.equal(tail, '文');
  assert.doesNotMatch(tail ?? '', /\uFFFD/u);
  const wider = registry.output(job.id, 6);
  assert.equal(wider, '中文');
});

test('output：尾部窗口小于一个多字节字符时跳过续字节（宁空不产 U+FFFD）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  appendFileSync(job.logFile, 'A中文', 'utf8');
  // 最后 2 字节窗口恰好落在「文」的 UTF-8 中间：起点右移到首字节后已越过窗口 ⇒ 返回空串。
  const tail = registry.output(job.id, 2);
  assert.equal(tail, '');
  assert.doesNotMatch(tail, /\uFFFD/u);
});

test('output：fstat 失败时返回空串（收尾不抛）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {});
  appendFileSync(job.logFile, 'hello', 'utf8');
  harness.failFstat = true;
  assert.equal(registry.output(job.id, 100), '');
});

test('容量：满 20 条且无已结束作业 ⇒ 拒绝；有已结束作业 ⇒ 淘汰最早一条', () => {
  const { registry } = registryOf();
  mkdirSync(join(roots[0] ?? '', '.attestkern', 'jobs'), { recursive: true });
  for (let index = 0; index < BackgroundJobRegistry.MAX_JOBS; index += 1) {
    registry.start(`cmd-${String(index)}`, {});
  }
  assert.equal(registry.list().length, 20);
  assert.throws(
    () => registry.start('overflow', {}),
    /后台作业数已达上限 20，且无已结束作业可回收/u,
  );
  children[0]?.emit('exit', 0);
  const replacement = registry.start('replacement', {});
  assert.equal(replacement.id, 'bg-21');
  assert.equal(registry.list().length, 20);
  assert.equal(registry.status('bg-1'), undefined);
  assert.deepEqual(
    registry.list().map((job) => job.id),
    ['bg-2', 'bg-3', 'bg-4', 'bg-5', 'bg-6', 'bg-7', 'bg-8', 'bg-9', 'bg-10', 'bg-11', 'bg-12', 'bg-13', 'bg-14', 'bg-15', 'bg-16', 'bg-17', 'bg-18', 'bg-19', 'bg-20', 'bg-21'],
  );
});


test('CR3 start：cwd 按调用方会话覆盖（子代理后台命令不得落在装配根）', () => {
  const { root, registry } = registryOf();
  const childRoot = join(root, 'child-workspace');
  mkdirSync(childRoot, { recursive: true });
  registry.start('pwd', {}, childRoot);
  const overridden = harness.spawn.mock.calls[0]?.[2] as Record<string, unknown>;
  assert.equal(overridden['cwd'], childRoot);
  // 未指定（或空串）仍回落装配期根：老调用方行为不变。
  registry.start('pwd', {});
  const fallback = harness.spawn.mock.calls[1]?.[2] as Record<string, unknown>;
  assert.equal(fallback['cwd'], root);
  registry.start('pwd', {}, '');
  const empty = harness.spawn.mock.calls[2]?.[2] as Record<string, unknown>;
  assert.equal(empty['cwd'], root);
});
