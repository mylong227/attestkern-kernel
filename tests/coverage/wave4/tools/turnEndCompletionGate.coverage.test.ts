/**
 * 覆盖补测：`adapters/tool/verify/turnEndCompletionGate.ts`（回合结束完成闸门）。
 *
 * 命令执行器为桩（不起 shell、不跑真实测试）：
 * - 超时 / 非零退出（有堆栈帧与无堆栈帧两种摘要）；
 * - 退出码 0 的第二道判据：显式零测试证据、计数里 failed>0、真正通过；
 * - 执行器抛错 ⇒ 可读「无法验证」；取消信号已 abort ⇒ 让取消向上传播；
 * - 传入执行器的参数（命令 / 工作区 / 超时 / 输出上限 / 会话 / 信号）逐项核对。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { TestCommandRunner } from '../../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../src/contracts/ports/runtime/testRunOutcome.ts';
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { TurnEndCompletionGate } from '../../../../src/kernel/adapters/tool/verify/turnEndCompletionGate.ts';

interface RunnerCall {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly sessionId: string;
  readonly signal: AbortSignal | undefined;
}

class StubRunner implements TestCommandRunner {
  public readonly calls: RunnerCall[] = [];
  public outcome: TestRunOutcome = {
    exitCode: 0,
    output: '',
    timedOut: false,
  };
  public throwOnRun = false;
  public thrown: unknown = undefined;

  public async run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
    attemptId?: string,
  ): Promise<TestRunOutcome> {
    this.calls.push({ command, cwd, timeoutMs, maxOutputBytes, sessionId, signal });
    if (this.throwOnRun) throw this.thrown;
    return { ...this.outcome, attemptId: attemptId! };
  }
}

const policy = (): SelfVerifyPolicy =>
  SelfVerifyPolicy.from({
    command: 'node --test',
    timeoutMs: 1_234,
    maxOutputBytes: 999,
    maxDigestLines: 3,
  });

const gateOf = (runner: StubRunner, workspaceRoot = 'C:/ws'): TurnEndCompletionGate =>
  new TurnEndCompletionGate({ policy: policy(), workspaceRoot, runner });

test('turn-end：kind 为 turn-end，执行器收到完整预算参数', async () => {
  const runner = new StubRunner();
  const gate = gateOf(runner);
  assert.equal(gate.kind, 'turn-end');
  const signal = new AbortController().signal;
  assert.equal(await gate.verify('sess-1', signal), undefined);
  assert.deepEqual(runner.calls, [
    {
      command: 'node --test',
      cwd: 'C:/ws',
      timeoutMs: 1_234,
      maxOutputBytes: 999,
      sessionId: 'sess-1',
      signal,
    },
  ]);
});

test('turn-end：超时 ⇒ 带超时毫秒数与命令的提示', async () => {
  const runner = new StubRunner();
  runner.outcome = { exitCode: null, output: '', timedOut: true };
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /\[完成闸门\] 回合结束验证命令超时（1234ms）：node --test/u);
  assert.match(message ?? '', /请缩小验证范围/u);
});

test('turn-end：非零退出 ⇒ 保留退出码，隐藏测试原文与未确认的堆栈路径', async () => {
  const runner = new StubRunner();
  runner.outcome = {
    exitCode: 2,
    output: 'not ok 1 - boom\n    at run (src/a.ts:10:5)\n# fail 1',
    timedOut: false,
  };
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /\[完成闸门\] 回合结束验证未通过（exit=2）：node --test/u);
  assert.doesNotMatch(message ?? '', /boom|src\/a\.ts/u);
  assert.match(message ?? '', /请在宿主端查看验证详情/u);
});

test('turn-end：非零退出且无堆栈帧 ⇒ 只给失败摘要', async () => {
  const runner = new StubRunner();
  runner.outcome = { exitCode: 1, output: 'not ok 1 - boom', timedOut: false };
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /回合结束验证未通过（exit=1）/u);
  assert.equal((message ?? '').includes('位置候选'), false);
});

test('turn-end：exit=0 但显式零测试证据 ⇒ 拦截（零测试 ≠ 通过）', async () => {
  const runner = new StubRunner();
  runner.outcome = { exitCode: 0, output: '# tests 0\n# pass 0\n# fail 0', timedOut: false };
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /一条测试都没跑/u);
  assert.match(message ?? '', /runner=node-test/u);
  assert.match(message ?? '', /glob 未匹配到任何测试文件/u);
});

test('turn-end：exit=0 但计数里 failed>0 ⇒ 以计数为准拦截', async () => {
  const runner = new StubRunner();
  runner.outcome = { exitCode: 0, output: '# tests 3\n# pass 2\n# fail 1', timedOut: false };
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /报告了 1 个失败用例，但退出码为 0/u);
  assert.match(message ?? '', /total=3 passed=2 failed=1/u);
});

test('turn-end：exit=0 且计数正常 / 拿不到汇总行 ⇒ 放行（undefined）', async () => {
  const clean = new StubRunner();
  clean.outcome = { exitCode: 0, output: '# tests 2\n# pass 2\n# fail 0', timedOut: false };
  assert.equal(await gateOf(clean).verify('sess-1'), undefined);

  const unknown = new StubRunner();
  unknown.outcome = { exitCode: 0, output: 'all good', timedOut: false };
  assert.equal(await gateOf(unknown).verify('sess-1'), undefined);
});

test('turn-end：执行器抛 Error ⇒ 无法验证 + 原始原因（signal 未 abort）', async () => {
  const runner = new StubRunner();
  runner.throwOnRun = true;
  runner.thrown = new Error('spawn EACCES');
  const signal = new AbortController().signal;
  const message = await gateOf(runner).verify('sess-1', signal);
  assert.match(message ?? '', /\[完成闸门\] 无法验证：EACCES/u);
});

test('turn-end：执行器抛非 Error 值 ⇒ String 归一', async () => {
  const runner = new StubRunner();
  runner.throwOnRun = true;
  runner.thrown = 'plain-string';
  const message = await gateOf(runner).verify('sess-1');
  assert.match(message ?? '', /无法验证：请在宿主端查看验证详情/u);
  assert.doesNotMatch(message ?? '', /plain-string/u);
});

test('turn-end：取消信号已 abort ⇒ 取消向上传播（不伪装成验证失败）', async () => {
  const runner = new StubRunner();
  runner.throwOnRun = true;
  runner.thrown = new Error('aborted by transport');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    gateOf(runner).verify('sess-1', controller.signal),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
});
