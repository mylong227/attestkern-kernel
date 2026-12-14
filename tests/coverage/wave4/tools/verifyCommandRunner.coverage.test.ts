/**
 * 覆盖补测：`util/verifyCommandRunner.ts`（受控验证命令执行器）。
 *
 * 命令执行**全部注入桩**：`node:child_process` 的 `spawn` / `spawnSync` 被 mock，
 * 不真实起任何 shell / 进程。覆盖：
 * - 正常退出 / 非零退出 / spawn 同步抛错（ran:false）/ 进程 error 事件；
 * - 超时终止：PID 缺失、Win32 `taskkill /T`、POSIX 杀进程组（含降级与二次失败）；
 * - 输出累积：stdout+stderr 合并、字符串块、字节上限截断（room>0 / room<=0）；
 * - 缺省预算（<=0 / NaN 回落常量）、显式 args（shell=false）、空 stream。
 */
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { VerifyCommandRunner } from '../../../../src/kernel/util/verifyCommandRunner.ts';

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
  spawnSync: vi.fn(),
}));

class FakeStream extends EventEmitter {
  public destroyed = false;

  public destroy(): void {
    this.destroyed = true;
  }
}

class FakeChild extends EventEmitter {
  public pid: number | undefined;
  public readonly stdout: FakeStream | null;
  public readonly stderr: FakeStream | null;
  public readonly signals: (string | number | undefined)[] = [];
  public throwOnKill = false;

  public constructor(options: { readonly pid?: number | undefined; readonly streams?: boolean } = {}) {
    super();
    this.pid = options.pid;
    const withStreams = options.streams !== false;
    this.stdout = withStreams ? new FakeStream() : null;
    this.stderr = withStreams ? new FakeStream() : null;
  }

  public kill(signal?: string | number): boolean {
    if (this.throwOnKill) throw new Error('kill failed');
    this.signals.push(signal);
    return true;
  }
}

const spawnMock = vi.mocked(spawn);

/** taskkill 的异步桩：可配置延迟关闭（`AsyncChildProcess` 收 stdout/stderr 为 null，stdin 置 null）。 */
class FakeTaskkill extends EventEmitter {
  public readonly pid = 1_000_001;
  public readonly stdout = null;
  public readonly stderr = null;
  public readonly stdin = null;

  public constructor() {
    super();
    const delay = taskkillDelayMs;
    if (delay <= 0) setImmediate(() => this.emit('close', 0));
    else setTimeout(() => this.emit('close', 0), delay);
  }
}

/** 让 `spawn('taskkill', …)` 抛错（模拟 taskkill 不可用）。 */
let taskkillThrows = false;
/** taskkill 桩的关闭延迟（毫秒；0 = 下一 tick）。 */
let taskkillDelayMs = 0;

const useChild = (child: FakeChild): FakeChild => {
  spawnMock.mockImplementation((file: string) => {
    if (file === 'taskkill') {
      if (taskkillThrows) throw new Error('taskkill missing');
      return new FakeTaskkill() as unknown as ChildProcess;
    }
    return child as unknown as ChildProcess;
  });
  return child;
};

/** 取最近一次 taskkill 的 spawn 调用参数。 */
const taskkillCall = (): readonly unknown[] | undefined =>
  spawnMock.mock.calls.filter((call) => call[0] === 'taskkill').at(-1);

const spawnOptionsOf = (): {
  readonly cwd?: string;
  readonly shell?: boolean;
  readonly stdio?: unknown;
  readonly detached?: boolean;
  readonly windowsHide?: boolean;
} => {
  const call = spawnMock.mock.calls.at(-1);
  assert.ok(call !== undefined);
  return call[2] as unknown as {
    readonly cwd?: string;
    readonly shell?: boolean;
    readonly stdio?: unknown;
    readonly detached?: boolean;
    readonly windowsHide?: boolean;
  };
};

const withPlatform = async (platform: NodeJS.Platform, body: () => Promise<void>): Promise<void> => {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
};

const killThrows = (code: string): void => {
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(code), { code });
  });
};

beforeEach(() => {
  spawnMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('run：正常退出合并 stdout/stderr，spawn 参数完整', async () => {
  const child = useChild(new FakeChild({ pid: 4242 }));
  const pending = VerifyCommandRunner.run('node --test', 'C:/ws', 1_000, 1_024);
  setImmediate(() => {
    child.stdout?.emit('data', Buffer.from('out-1|'));
    child.stderr?.emit('data', 'err-1');
    child.emit('close', 0);
  });
  const outcome = await pending;

  assert.equal(outcome.ran, true);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.output, 'out-1|err-1');
  assert.equal(outcome.timedOut, false);
  assert.equal(outcome.truncated, false);
  assert.equal(outcome.error, undefined);

  const options = spawnOptionsOf();
  assert.equal(options.cwd, 'C:/ws');
  assert.equal(options.shell, true);
  assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(options.detached, process.platform !== 'win32');
  assert.equal(options.windowsHide, true);
  assert.deepEqual(spawnMock.mock.calls.at(-1)?.[1], []);
});

test('run：非零退出码 ⇒ ok=false，仍算「确实跑过」', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('false', 'C:/ws', 1_000, 1_024);
  setImmediate(() => child.emit('close', 3));
  const outcome = await pending;
  assert.equal(outcome.ran, true);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.exitCode, 3);
});

test('run：close 为 null（被信号终止）⇒ exitCode=null、ok=false', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 1_024);
  setImmediate(() => child.emit('close', null));
  const outcome = await pending;
  assert.equal(outcome.exitCode, null);
  assert.equal(outcome.ok, false);
});

test('run：spawn 同步抛错 ⇒ ran=false 且不启动定时器', async () => {
  spawnMock.mockImplementation(() => {
    throw new Error('ENOENT: toolchain missing');
  });
  const outcome = await VerifyCommandRunner.run('missing-tool', 'C:/ws', 1_000, 1_024);
  assert.equal(outcome.ran, false);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.exitCode, null);
  assert.equal(outcome.output, '');
  assert.equal(outcome.timedOut, false);
  assert.equal(outcome.truncated, false);
  assert.match(outcome.error ?? '', /ENOENT/u);
});

test('run：进程 error 事件 ⇒ 失败结果；后到的 close 被 settled 拦下', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 1_024);
  setImmediate(() => {
    child.emit('error', new Error('boom'));
    child.emit('close', 0);
  });
  const outcome = await pending;
  assert.equal(outcome.ran, true);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.exitCode, null);
  assert.equal(outcome.error, 'boom');
});

test('run：超时终止（当前平台），并销毁两路输出流', async () => {
  killThrows('ESRCH');
  const child = useChild(new FakeChild({ pid: 5555 }));
  const outcome = await VerifyCommandRunner.run('slow-cmd', 'C:/ws', 5, 1_024);
  assert.equal(outcome.timedOut, true);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.exitCode, null);
  assert.match(outcome.error ?? '', /超时（5ms）/u);
  assert.equal(child.stdout?.destroyed, true);
  assert.equal(child.stderr?.destroyed, true);
  assert.equal(child.signals.at(-1), 'SIGKILL');
});

test('run：超时且 pid 缺失 ⇒ 只对直接子进程 kill；kill 失败也不抛', async () => {
  const child = useChild(new FakeChild({ pid: undefined }));
  const outcome = await VerifyCommandRunner.run('slow-cmd', 'C:/ws', 5, 1_024);
  assert.equal(outcome.timedOut, true);
  assert.deepEqual(child.signals, ['SIGKILL']);

  // pid 缺失分支里 child.kill 抛错：catch 吞掉，仍返回超时结果。
  const fragile = new FakeChild({ pid: undefined });
  fragile.throwOnKill = true;
  useChild(fragile);
  const second = await VerifyCommandRunner.run('slow-cmd', 'C:/ws', 5, 1_024);
  assert.equal(second.timedOut, true);
});

test('CR5：超时窗口内被杀子进程先 close ⇒ 仍归因 timedOut（不得退化成普通非零退出）', async () => {
  await withPlatform('win32', async () => {
    taskkillThrows = false;
    taskkillDelayMs = 40;
    vi.useFakeTimers();
    try {
      const child = useChild(new FakeChild({ pid: 999 }));
      const pending = VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
      // 定时器 5ms 触发后 taskkill 还在跑，被杀的 cmd.exe 先发 close。
      setTimeout(() => child.emit('close', 1), 10);
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(40);
      const outcome = await pending;
      assert.equal(outcome.timedOut, true, '超时归因不得被子进程 close 抢先抹掉');
      assert.match(outcome.error ?? '', /超时（5ms）/u);
      assert.equal(outcome.ok, false);
    } finally {
      vi.useRealTimers();
      taskkillDelayMs = 0;
    }
  });
});

test('terminate：Win32 用异步 taskkill /T /F（不再依赖被硬拦的同步 spawnSync），两处失败都不抛', async () => {
  await withPlatform('win32', async () => {
    taskkillThrows = false;
    const child = useChild(new FakeChild({ pid: 777 }));
    const outcome = await VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
    assert.equal(outcome.timedOut, true);
    const call = taskkillCall();
    assert.ok(call !== undefined, 'Windows 杀树必须走 taskkill');
    assert.deepEqual(call[1], ['/pid', '777', '/T', '/F']);
    assert.equal((call[2] as { readonly stdio?: unknown }).stdio, 'ignore');
    assert.deepEqual(child.signals, ['SIGKILL']);

    // taskkill 起不来且 child.kill 也抛错：仍然正常返回超时结果。
    taskkillThrows = true;
    const fragile = new FakeChild({ pid: 778 });
    fragile.throwOnKill = true;
    useChild(fragile);
    const second = await VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
    assert.equal(second.timedOut, true);
    taskkillThrows = false;
  });
});

test('terminate：POSIX 杀进程组；组杀失败降级 kill；降级再失败也不抛', async () => {
  await withPlatform('linux', async () => {
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    });
    const child = useChild(new FakeChild({ pid: 888 }));
    const outcome = await VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
    assert.equal(outcome.timedOut, true);
    assert.deepEqual(processKill.mock.calls.at(-1), [-888, 'SIGKILL']);
    assert.deepEqual(child.signals, ['SIGKILL']);

    // 组杀成功 ⇒ 不再对直接子进程发信号。
    processKill.mockImplementation(() => true);
    const second = useChild(new FakeChild({ pid: 889 }));
    await VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
    assert.deepEqual(second.signals, []);

    // 组杀失败且 child.kill 也失败 ⇒ catch 吞掉，仍返回超时结果。
    processKill.mockImplementation(() => {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    });
    const third = new FakeChild({ pid: 890 });
    third.throwOnKill = true;
    useChild(third);
    const thirdOutcome = await VerifyCommandRunner.run('slow', 'C:/ws', 5, 1_024);
    assert.equal(thirdOutcome.timedOut, true);
  });
});

test('collect：字节上限截断（room>0 与 room<=0），超限后不再累积', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 10);
  setImmediate(() => {
    child.stdout?.emit('data', Buffer.from('0123456789ABC'));
    child.stderr?.emit('data', Buffer.from('xyz'));
    child.emit('close', 0);
  });
  const outcome = await pending;
  assert.equal(outcome.output, '0123456789');
  assert.equal(outcome.truncated, true);
});

test('collect：恰好等于上限不截断；多字节字符串按 UTF-8 计字节', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 10);
  setImmediate(() => {
    child.stdout?.emit('data', 'abc');
    child.stderr?.emit('data', '1234567');
    child.emit('close', 0);
  });
  const outcome = await pending;
  assert.equal(outcome.output, 'abc1234567');
  assert.equal(outcome.truncated, false);

  const multi = useChild(new FakeChild({ pid: 1 }));
  const secondPending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 5);
  setImmediate(() => {
    multi.stdout?.emit('data', '你好');
    multi.emit('close', 0);
  });
  const second = await secondPending;
  assert.equal(second.truncated, true);
  assert.ok(second.output.length > 0);
});

test('collect：stdout/stderr 为 null 时跳过（输出为空串）', async () => {
  const child = useChild(new FakeChild({ pid: 1, streams: false }));
  const pending = VerifyCommandRunner.run('x', 'C:/ws', 1_000, 1_024);
  setImmediate(() => child.emit('close', 0));
  const outcome = await pending;
  assert.equal(outcome.output, '');
  assert.equal(outcome.ok, true);
});

test('run：timeoutMs / maxOutputBytes 非正或 NaN 时回落缺省预算', async () => {
  for (const [timeoutMs, maxOutputBytes] of [
    [0, 0],
    [-1, -5],
    [Number.NaN, Number.NaN],
  ] as const) {
    const child = useChild(new FakeChild({ pid: 1 }));
    const pending = VerifyCommandRunner.run('x', 'C:/ws', timeoutMs, maxOutputBytes);
    setImmediate(() => child.emit('close', 0));
    const outcome = await pending;
    assert.equal(outcome.ok, true);
  }
});

test('run：显式 args ⇒ shell=false 且参数透传', async () => {
  const child = useChild(new FakeChild({ pid: 1 }));
  const pending = VerifyCommandRunner.run('node', 'C:/ws', 1_000, 1_024, ['--test', 'a.js']);
  setImmediate(() => child.emit('close', 0));
  const outcome = await pending;
  assert.equal(outcome.ok, true);
  assert.deepEqual(spawnMock.mock.calls.at(-1)?.[1], ['--test', 'a.js']);
  assert.equal(spawnOptionsOf().shell, false);
});

test('常量：缺省超时与缺省输出上限是文档承诺的值', () => {
  assert.equal(VerifyCommandRunner.DEFAULT_TIMEOUT_MS, 120_000);
  assert.equal(VerifyCommandRunner.DEFAULT_MAX_OUTPUT_BYTES, 64 * 1024);
});
