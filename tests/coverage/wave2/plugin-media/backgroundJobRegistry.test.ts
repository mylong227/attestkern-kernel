/**
 * Wave2 / shell：`BackgroundJobRegistry` 的注册表语义。
 *
 * 判据口径：假子进程（EventEmitter）+ 临时工作区，**不 spawn 真实 shell、不发真实信号**。
 * 覆盖启动快照、退出/错误收敛、日志尾部（含 UTF-8 起点对齐）、kill 语义、容量淘汰
 * 与会话归属（2026-12-12 CR R4/p19-1：跨会话不可见/不可操作）。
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
  processTreeKiller: {
    kill: vi.fn(),
    killPid: killHarness.killPid,
  },
}));

const { BackgroundJobRegistry } = await import(
  '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts'
);

/** 默认会话（绝大多数用例只关心注册表语义，不关心跨会话）。 */
const SESSION = 'sess-a';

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
  const job = registry.start('echo hi', { PATH: 'x' }, { sessionId: SESSION });
  assert.equal(job.id, 'bg-1');
  assert.equal(job.pid, 4000);
  assert.equal(job.command, 'echo hi');
  assert.equal(job.sessionId, SESSION);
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
  assert.deepEqual(registry.list(SESSION), [job]);
  assert.deepEqual(registry.status('bg-1', SESSION), job);
  assert.equal(registry.status('nope', SESSION), undefined);
});

test('start：后台命令沿用本注册表的控制台策略，不影响其他注册表', () => {
  const first = registryOf().registry;
  const second = registryOf().registry;
  first.consolePolicy.requireInheritance();
  first.start('echo one', {}, { sessionId: SESSION });
  second.start('echo two', {}, { sessionId: SESSION });
  assert.equal(harness.spawn.mock.calls[0]?.[2].windowsHide, false);
  assert.equal(harness.spawn.mock.calls[1]?.[2].windowsHide, true);
});

test('start：pid 缺失时仍登记（kill 返回 false）', () => {
  const { registry } = registryOf();
  harness.spawn.mockImplementation(() => {
    const child = new FakeChild(undefined);
    children.push(child);
    return child;
  });
  const job = registry.start('cmd', {}, { sessionId: SESSION });
  assert.equal(job.pid, undefined);
  assert.equal(registry.kill(job.id, SESSION), false);
  assert.equal(killHarness.killPid.mock.calls.length, 0);
});

test('exit 事件：running → exited 并记录退出码；已 killed 的作业不被改写', () => {
  const { registry } = registryOf();
  const first = registry.start('a', {}, { sessionId: SESSION });
  const second = registry.start('b', {}, { sessionId: SESSION });
  children[0]?.emit('exit', 0);
  assert.equal(registry.status(first.id, SESSION)?.status, 'exited');
  assert.equal(registry.status(first.id, SESSION)?.exitCode, 0);
  registry.kill(second.id, SESSION);
  assert.equal(registry.status(second.id, SESSION)?.status, 'killed');
  children[1]?.emit('exit', 137);
  assert.equal(registry.status(second.id, SESSION)?.status, 'killed');
  assert.equal(registry.status(second.id, SESSION)?.exitCode, null);
});

test('error 事件：spawn 失败收敛为 exited/-1（不产生 unhandled error）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  children[0]?.emit('error', new Error('ENOENT'));
  assert.equal(registry.status(job.id, SESSION)?.status, 'exited');
  assert.equal(registry.status(job.id, SESSION)?.exitCode, -1);
});

test('spawn 抛错：start 向上抛且不登记半成品（fd 仍被关闭）', () => {
  const { root, registry } = registryOf();
  harness.spawn.mockImplementation(() => {
    throw new Error('EACCES');
  });
  assert.throws(() => registry.start('a', {}, { sessionId: SESSION }), /EACCES/u);
  assert.deepEqual(registry.list(SESSION), []);
  // 后续作业仍可正常启动（seq 已自增，证明无残留状态）。
  harness.spawn.mockImplementation(() => {
    const child = new FakeChild(4100);
    children.push(child);
    return child;
  });
  const next = registry.start('b', {}, { sessionId: SESSION });
  assert.equal(next.id, 'bg-2');
  assert.equal(next.logFile, join(root, '.attestkern', 'jobs', 'bg-2.log'));
});

test('kill：已知 pid 走进程树终止并置 killed；未知 id 返回 false', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  assert.equal(registry.kill(job.id, SESSION), true);
  assert.equal(killHarness.killPid.mock.calls.length, 1);
  assert.equal(killHarness.killPid.mock.calls[0]?.[0], job.pid);
  assert.equal(registry.status(job.id, SESSION)?.status, 'killed');
  assert.equal(registry.kill('bg-nope', SESSION), false);
});

test('output：未知 id → undefined；空日志 → 空串；cap<=0 收敛为 1 字节', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  assert.equal(registry.output('bg-nope', 100, SESSION), undefined);
  assert.equal(registry.output(job.id, 100, SESSION), '');
  appendFileSync(job.logFile, 'hello', 'utf8');
  assert.equal(registry.output(job.id, 100, SESSION), 'hello');
  assert.equal(registry.output(job.id, 0, SESSION), 'o');
  assert.equal(registry.output(job.id, -5, SESSION), 'o');
});

test('output：尾部按字节截取时对齐 UTF-8 首字节（不产出 U+FFFD）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  appendFileSync(job.logFile, 'AA中文', 'utf8');
  const tail = registry.output(job.id, 3, SESSION);
  assert.equal(tail, '文');
  assert.doesNotMatch(tail ?? '', /\uFFFD/u);
  const wider = registry.output(job.id, 6, SESSION);
  assert.equal(wider, '中文');
});

test('output：尾部窗口小于一个多字节字符时跳过续字节（宁空不产 U+FFFD）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  appendFileSync(job.logFile, 'A中文', 'utf8');
  // 最后 2 字节窗口恰好落在「文」的 UTF-8 中间：起点右移到首字节后已越过窗口 ⇒ 返回空串。
  const tail = registry.output(job.id, 2, SESSION);
  assert.equal(tail, '');
  assert.doesNotMatch(tail, /\uFFFD/u);
});

test('output：fstat 失败时返回空串（收尾不抛）', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  appendFileSync(job.logFile, 'hello', 'utf8');
  harness.failFstat = true;
  assert.equal(registry.output(job.id, 100, SESSION), '');
});

test('会话归属：会话 B 看不到/读不到/杀不掉 A 的作业，且拒绝原因可判定', () => {
  const { registry } = registryOf();
  const job = registry.start('a', {}, { sessionId: SESSION });
  assert.deepEqual(registry.list('sess-b'), []);
  assert.equal(registry.status(job.id, 'sess-b'), undefined);
  assert.equal(registry.output(job.id, 100, 'sess-b'), undefined);
  assert.equal(registry.kill(job.id, 'sess-b'), false);
  assert.equal(killHarness.killPid.mock.calls.length, 0);
  assert.equal(registry.isForeign(job.id, 'sess-b'), true);
  assert.equal(registry.isForeign(job.id, SESSION), false);
  // 归属会话自身仍可读、可杀。
  assert.notEqual(registry.status(job.id, SESSION), undefined);
  assert.equal(registry.kill(job.id, SESSION), true);
});

test('release 回调：作业结束（exit/error/淘汰）只跑一次', () => {
  const { registry } = registryOf();
  const first = registry.start('a', {}, { sessionId: SESSION });
  const second = registry.start('b', {}, { sessionId: SESSION });
  const calls: string[] = [];
  registry.attachRelease(first.id, () => calls.push('first'));
  registry.attachRelease(second.id, () => calls.push('second'));
  children[0]?.emit('exit', 0);
  assert.deepEqual(calls, ['first']);
  children[0]?.emit('exit', 0);
  assert.deepEqual(calls, ['first'], '同一作业的释放回调不得重复执行');
  children[1]?.emit('error', new Error('ENOENT'));
  assert.deepEqual(calls, ['first', 'second']);
});

test('容量：全局满 20 条且无已结束作业 ⇒ 拒绝；有已结束作业 ⇒ 淘汰最早一条', () => {
  const { registry } = registryOf();
  mkdirSync(join(roots[0] ?? '', '.attestkern', 'jobs'), { recursive: true });
  // 每条作业独立会话：本用例只钉**全局**上限（会话上限由下一条用例钉）。
  for (let index = 0; index < BackgroundJobRegistry.MAX_JOBS; index += 1) {
    registry.start(`cmd-${String(index)}`, {}, { sessionId: `s${String(index)}` });
  }
  let total = 0;
  for (let index = 0; index < BackgroundJobRegistry.MAX_JOBS; index += 1) {
    total += registry.list(`s${String(index)}`).length;
  }
  assert.equal(total, 20);
  assert.throws(
    () => registry.start('overflow', {}, { sessionId: 's-overflow' }),
    /后台作业数已达上限 20，且无已结束作业可回收/u,
  );
  children[0]?.emit('exit', 0);
  const replacement = registry.start('replacement', {}, { sessionId: 's-replacement' });
  assert.equal(replacement.id, 'bg-21');
  total = registry.list('s-replacement').length;
  for (let index = 1; index < BackgroundJobRegistry.MAX_JOBS; index += 1) {
    total += registry.list(`s${String(index)}`).length;
  }
  assert.equal(total, 20);
  assert.equal(registry.status('bg-1', 's0'), undefined);
});

test('容量：单会话满 8 条 ⇒ 拒绝占满；有已结束作业 ⇒ 回收本会话最旧一条', () => {
  const { registry } = registryOf();
  for (let index = 0; index < BackgroundJobRegistry.MAX_JOBS_PER_SESSION; index += 1) {
    registry.start(`own-${String(index)}`, {}, { sessionId: SESSION });
  }
  assert.equal(registry.list(SESSION).length, BackgroundJobRegistry.MAX_JOBS_PER_SESSION);
  assert.throws(
    () => registry.start('own-overflow', {}, { sessionId: SESSION }),
    /本会话后台作业数已达上限 8，且无已结束作业可回收/u,
  );
  // 其它会话不受影响（全局仍有容量）。
  const other = registry.start('other', {}, { sessionId: 'sess-b' });
  assert.equal(other.id, 'bg-9');
  children[0]?.emit('exit', 0);
  const recycled = registry.start('own-recycled', {}, { sessionId: SESSION });
  assert.equal(registry.list(SESSION).length, BackgroundJobRegistry.MAX_JOBS_PER_SESSION);
  assert.equal(registry.status('bg-1', SESSION), undefined);
  assert.notEqual(registry.status(recycled.id, SESSION), undefined);
});

test('CR3 start：cwd 按调用方会话覆盖（子代理后台命令不得落在装配根）', () => {
  const { root, registry } = registryOf();
  const childRoot = join(root, 'child-workspace');
  mkdirSync(childRoot, { recursive: true });
  registry.start('pwd', {}, { cwd: childRoot, sessionId: SESSION });
  const overridden = harness.spawn.mock.calls[0]?.[2] as Record<string, unknown>;
  assert.equal(overridden['cwd'], childRoot);
  // 未指定（或空串）仍回落装配期根：老调用方行为不变。
  registry.start('pwd', {}, { sessionId: SESSION });
  const fallback = harness.spawn.mock.calls[1]?.[2] as Record<string, unknown>;
  assert.equal(fallback['cwd'], root);
  registry.start('pwd', {}, { cwd: '', sessionId: SESSION });
  const empty = harness.spawn.mock.calls[2]?.[2] as Record<string, unknown>;
  assert.equal(empty['cwd'], root);
});

test('CR3 start：日志目录随调用期 cwd 派生（子代理后台作业日志落隔离树）', () => {
  const { root, registry } = registryOf();
  const childRoot = join(root, 'child-workspace');
  mkdirSync(childRoot, { recursive: true });
  const job = registry.start('pwd', {}, { cwd: childRoot, sessionId: SESSION });
  assert.equal(job.logFile, join(childRoot, '.attestkern', 'jobs', 'bg-1.log'));
  assert.equal(existsSync(job.logFile), true);
});
