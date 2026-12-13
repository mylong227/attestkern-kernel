/**
 * wave7 清扫 · 适配器小件一批（全部注入桩，只在 attestkern-cov-z- 临时目录里落盘）：
 *
 * - `CommandGlob`：`*` / `?` 通配与正则元字符转义、空模式 fail-closed；
 * - `ShellChildEnv`：`NODE_OPTIONS` 代理 shim 清理（含悬空 `--require` 连坐）与子进程白名单继承；
 * - `FileWriteLeaseHandle`：租约读/写/备份/删除与 ENOENT 口径、其余错误原样抛；
 * - `StackFrameParser`：Node/Python/Rust/Go/Java/pytest 帧形态与噪声剔除、去重、限量；
 * - `VerdictTracer`：预判可用性探测与 fail-open、shadow 观测、配对 trace 落盘与异常吞掉。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { CommandGlob } from '../../../../src/kernel/adapters/approval/commandGlob.ts';
import { FileWriteLeaseHandle } from '../../../../src/kernel/adapters/tool/fs/fileWriteLeaseHandle.ts';
import { ShellChildEnv } from '../../../../src/kernel/adapters/tool/shell/shellChildEnv.ts';
import { StackFrameParser } from '../../../../src/kernel/adapters/tool/verify/stackFrameParser.ts';
import { VerdictTracer } from '../../../../src/kernel/adapters/tool/verify/verdictTracer.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import type { AsyncFileLock } from '../../../../src/kernel/util/concurrency/asyncFileLock.ts';
import type { DecisionEngine } from '../../../../src/contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionRequest } from '../../../../src/contracts/ports/decision/decisionEngine/decisionRequest.ts';
import type { DecisionResponse } from '../../../../src/contracts/ports/decision/decisionEngine/decisionResponse.ts';
import type { DecisionTrace } from '../../../../src/contracts/ports/decision/decisionTrace/decisionTrace.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-z-small-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 记录调用的锁桩：guard 计数可断言。 */
class LockStub {
  public guards = 0;
  public onGuard: (() => void) | undefined = undefined;

  public guard(): void {
    this.guards += 1;
    this.onGuard?.();
  }
}

const leaseOf = (path: string, lock: LockStub): FileWriteLeaseHandle =>
  new FileWriteLeaseHandle(path, lock as unknown as AsyncFileLock);

test('CommandGlob：* 与 ? 通配、元字符按字面量、空模式不匹配任何文本', () => {
  const glob = new CommandGlob();
  assert.equal(glob.matches('rm -rf *', 'rm -rf /tmp/x'), true);
  assert.equal(glob.matches('rm -rf *', 'rm -rfx'), false, '整串锚定');
  assert.equal(glob.matches('git ?e', 'git se'), true);
  assert.equal(glob.matches('git ?e', 'git see'), false, '? 只吃单字符');
  assert.equal(glob.matches('a.b', 'axb'), false, '`.` 是字面量不是任意字符');
  assert.equal(glob.matches('a.b', 'a.b'), true);
  assert.equal(glob.matches('f(x)+', 'f(x)+'), true, '括号与加号按字面量');
  assert.equal(glob.matches('', 'anything'), false, '空模式 fail-closed');
  assert.equal(glob.matches('*', '多行\n文本'), true, 's 旗标让 * 跨行');
  assert.equal(glob.toRegExp('a*').source, '^a.*$');
});

test('ShellChildEnv：剔除代理 shim 模块，连坐悬空 --require，白名单外变量不进子进程', () => {
  const env = KernelEnv.withSnapshot(
    {
      PATH: 'C:\\bin',
      TEMP: 'C:\\temp',
      ATTESTKERN_API_KEY: 'secret-should-not-leak',
      NODE_OPTIONS: '--max-old-space-size=512 --require node-language-shim.cjs -r node-safe-delete --enable-source-maps',
    },
    () => ShellChildEnv.clean(),
  );
  assert.equal(env.PATH, 'C:\\bin', '白名单变量保留');
  assert.equal(env.TEMP, 'C:\\temp');
  assert.equal(env.ATTESTKERN_API_KEY, undefined, '宿主密钥不进子进程');
  assert.equal(env.NODE_OPTIONS, '--max-old-space-size=512 --enable-source-maps', 'shim 与悬空 require 都被剔除');

  const inline = KernelEnv.withSnapshot(
    { NODE_OPTIONS: '--require=<abs>/node-brokered-fs.js --inspect' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(inline.NODE_OPTIONS, '--inspect', '--require=<shim> 整段丢弃且不留悬空旗标');

  const paired = KernelEnv.withSnapshot(
    { NODE_OPTIONS: '--require node-brokered-fs --inspect' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(paired.NODE_OPTIONS, '--inspect', '分离写法的 --require + shim 成对丢弃');

  const empty = KernelEnv.withSnapshot({ NODE_OPTIONS: '' }, () => ShellChildEnv.clean());
  assert.equal(empty.NODE_OPTIONS, '', '无 NODE_OPTIONS 时输出空串');
});

test('FileWriteLeaseHandle：读缺省 undefined、写入/备份/删除都先核锁；非 ENOENT 错误原样抛', async () => {
  const dir = makeTempDir();
  const lock = new LockStub();
  const target = join(dir, 'a.txt');
  const lease = leaseOf(target, lock);

  assert.equal(await lease.read(), undefined, '文件不存在 ⇒ undefined');
  await lease.backup();
  assert.equal(lock.guards, 0, '无内容可备份时不核锁');

  await lease.write('v1');
  assert.equal(lock.guards, 2, '写前 guard + rename 前 fencing 各一次');
  assert.equal(readFileSync(target, 'utf8'), 'v1');
  assert.equal(await lease.read(), 'v1');

  await lease.backup();
  assert.equal(lock.guards, 4);
  assert.equal(readFileSync(`${target}.bak`, 'utf8'), 'v1');

  await lease.remove();
  assert.equal(lock.guards, 5);
  assert.equal(await lease.read(), undefined);
  await lease.remove();

  lock.onGuard = () => {
    throw new Error('锁被接管');
  };
  await assert.rejects(lease.write('v2'), /锁被接管/u, 'guard 抛错必须穿透');
  assert.equal(lease.absolutePath, target);

  // fencing 必须压到 rename 前一刻：写前 guard 放行、替换前被接管 ⇒ 放弃写入。
  const takeoverDir = makeTempDir();
  const takeoverLock = new LockStub();
  const takeoverTarget = join(takeoverDir, 'b.txt');
  const takeoverLease = leaseOf(takeoverTarget, takeoverLock);
  let guardCalls = 0;
  takeoverLock.onGuard = () => {
    guardCalls += 1;
    if (guardCalls === 2) throw new Error('rename 前被接管');
  };
  await assert.rejects(takeoverLease.write('v2'), /rename 前被接管/u);
  assert.equal(existsSync(takeoverTarget), false, '被接管后不得留下半写入的目标文件');

  const directoryAsFile = leaseOf(dir, new LockStub());
  await assert.rejects(directoryAsFile.read(), (error: unknown) => {
    const code = (error as { code?: unknown }).code;
    return code !== 'ENOENT';
  }, '目录当文件读的 EISDIR/EPERM 不被吞');
});

test('StackFrameParser：各语言帧归一化为 文件:行，噪声与无扩展名片段剔除，去重限量', () => {
  const raw = [
    'AssertionError: expected 1 to equal 2',
    '    at fn (src/kernel/a.ts:12:34)',
    '    at src/kernel/a.ts:12:34',
    '  File "/app/x.py", line 7, in test_x',
    'x.py:9: AssertionError',
    '--> src/main.rs:21:5',
    '\t/app/x.go:33 +0x1f',
    'at com.Foo.bar(Foo.java:44)',
    '    at node:internal/process/task_queues:95:5',
    '    at fn (/repo/node_modules/pkg/index.js:1:1)',
    '    at <anonymous>',
    '    at new Promise (<anonymous>)',
    '    at C:\\repo\\b.ts:5:1',
  ].join('\n');
  assert.deepEqual(StackFrameParser.locate(raw), [
    'src/kernel/a.ts:12',
    '/app/x.py:7',
    'x.py:9',
    'src/main.rs:21',
    '/app/x.go:33',
    'Foo.java:44',
    'C:/repo/b.ts:5',
  ]);
  assert.deepEqual(StackFrameParser.locate(raw, 2), ['src/kernel/a.ts:12', '/app/x.py:7']);
  assert.deepEqual(StackFrameParser.locate(raw, 0), ['src/kernel/a.ts:12'], 'max<=0 取 1');
  assert.deepEqual(StackFrameParser.locate('全是噪声\nat node:internal/x:1'), []);
  assert.deepEqual(StackFrameParser.locate('at ./src/kernel/c.ts:3:1'), ['src/kernel/c.ts:3'], '前导 ./ 去掉');
  assert.deepEqual(
    StackFrameParser.locate('at /abs/no-extension:1'),
    [],
    '无扩展名片段（如 new Promise）不算定位',
  );
});

/** 决策引擎桩：可用性/决策结果/抛错都可注入。 */
class EngineStub implements DecisionEngine {
  public readonly name = 'stub';
  public available = true;
  public throwOnAvailability = false;
  public decideResult: DecisionResponse = {
    available: true,
    answers: { passTest: { noul: 0.75 } },
  };
  public decideError: Error | undefined = undefined;

  public isAvailable(): boolean {
    if (this.throwOnAvailability) throw new Error('探测炸了');
    return this.available;
  }

  public async decide(_request: DecisionRequest): Promise<DecisionResponse> {
    if (this.decideError !== undefined) throw this.decideError;
    return this.decideResult;
  }
}

const callOf = (): ToolCall => ({ id: 'c1', name: 'write_file', arguments: { path: 'a.ts' } });
const contextOf = (): ToolContext => ({ sessionId: 'sess-verdict', workspaceRoot: '.' });

test('VerdictTracer.observe：未接引擎 / 探测抛错 / 不可用 / 决策抛错 / 响应不可用都 fail-open', async () => {
  const bare = new VerdictTracer({ now: () => 1 });
  assert.equal(bare.mode, undefined);
  assert.equal(bare.hasPredictor, false);
  assert.deepEqual(await bare.observe(callOf(), contextOf()), { noul: undefined, available: false });

  const throwingAvailability = new EngineStub();
  throwingAvailability.throwOnAvailability = true;
  const tracerOf = (
    engine: EngineStub,
    extra: {
      mode?: 'shadow' | 'enforce';
      observer?: (observation: never) => void;
      trace?: { name: string; record: (trace: DecisionTrace) => void };
    } = {},
  ): VerdictTracer => new VerdictTracer({ predictor: engine, now: () => 42, ...extra } as never);
  assert.deepEqual(
    await tracerOf(throwingAvailability).observe(callOf(), contextOf()),
    { noul: undefined, available: false },
  );

  const unavailable = new EngineStub();
  unavailable.available = false;
  const unavailableTracer = tracerOf(unavailable);
  assert.equal(unavailableTracer.hasPredictor, true);
  assert.deepEqual(await unavailableTracer.observe(callOf(), contextOf()), {
    noul: undefined,
    available: false,
  });

  const decideThrows = new EngineStub();
  decideThrows.decideError = new Error('决策炸了');
  assert.deepEqual(await tracerOf(decideThrows).observe(callOf(), contextOf()), {
    noul: undefined,
    available: true,
  });

  const notAvailable = new EngineStub();
  notAvailable.decideResult = { available: false, answers: {} };
  assert.deepEqual(await tracerOf(notAvailable).observe(callOf(), contextOf()), {
    noul: undefined,
    available: true,
  });
});

test('VerdictTracer.observe：可用时返回 noul，observer 抛错被吞（fail-open）', async () => {
  const seen: unknown[] = [];
  const engine = new EngineStub();
  const tracer = new VerdictTracer({
    predictor: engine,
    mode: 'shadow',
    now: () => 7,
    observer: (observation) => {
      seen.push(observation);
    },
  });
  assert.equal(tracer.mode, 'shadow');
  assert.deepEqual(await tracer.observe(callOf(), contextOf()), { noul: 0.75, available: true });
  assert.deepEqual(seen, [
    { sessionId: 'sess-verdict', toolName: 'write_file', noul: 0.75, available: true },
  ]);

  const exploding = new VerdictTracer({
    predictor: new EngineStub(),
    now: () => 7,
    observer: () => {
      throw new Error('telemetry 炸了');
    },
  });
  assert.deepEqual(await exploding.observe(callOf(), contextOf()), { noul: 0.75, available: true });
});

test('VerdictTracer.emit：未接 mode 或 trace 不落盘；接了则带时钟落盘，写失败静默', () => {
  const traces: DecisionTrace[] = [];
  const sink = {
    name: 'memory-trace',
    record: (trace: DecisionTrace): void => {
      traces.push(trace);
    },
  };
  const noMode = new VerdictTracer({ trace: sink, now: () => 9 });
  noMode.emit(callOf(), contextOf(), 0.5, true, true, true, 0);
  assert.deepEqual(traces, [], '没有 mode 不落盘');

  const noSink = new VerdictTracer({ mode: 'enforce', now: () => 9 });
  noSink.emit(callOf(), contextOf(), 0.5, true, true, true, 0);
  assert.deepEqual(traces, [], '没有 trace 端口不落盘');

  const tracing = new VerdictTracer({ mode: 'enforce', trace: sink, now: () => 99 });
  tracing.emit(callOf(), contextOf(), 0.5, true, true, false, 1);
  assert.deepEqual(traces, [
    {
      sessionId: 'sess-verdict',
      toolName: 'write_file',
      mode: 'enforce',
      noul: 0.5,
      available: true,
      testRan: true,
      testPassed: false,
      testExitCode: 1,
      at: 99,
    },
  ]);

  const exploding = new VerdictTracer({
    mode: 'shadow',
    now: () => 1,
    trace: {
      name: 'boom',
      record: () => {
        throw new Error('落盘炸了');
      },
    },
  });
  assert.doesNotThrow(() => exploding.emit(callOf(), contextOf(), undefined, false, false, undefined, undefined));
});
