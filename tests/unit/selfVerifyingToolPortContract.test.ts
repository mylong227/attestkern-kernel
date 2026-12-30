/**
 * 自验证回环装饰器契约判据（真装饰器；测试执行器 / 决策引擎 / 记忆端口用假件）。
 *
 * 钉住的行为：对内层端口透明；只在「写源码成功」后触发；通过即静默；失败摘要 + 位置候选回灌；
 * 超时 / 无退出码 / 未能执行各自如实；定向测试（记住失败文件 → 收窄命令 → 跑通回全量）；
 * 冷却与每会话次数预算按会话隔离（可注入时钟）；会话表有界；
 * 假完成探测 / 失败反思 / 决策引擎 / 过程奖励全部 fail-open；
 * verdict 两档（shadow 只观测、enforce 才回灌）与配对 trace。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { SelfVerifyingToolPort } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import {
  SelfVerifyPolicy,
  type SelfVerifyPolicyOptions,
} from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type { DecisionEngine } from '../../src/contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionRequest } from '../../src/contracts/ports/decision/decisionEngine/decisionRequest.ts';
import type { DecisionResponse } from '../../src/contracts/ports/decision/decisionEngine/decisionResponse.ts';
import type { DecisionTrace } from '../../src/contracts/ports/decision/decisionTrace/decisionTrace.ts';
import type { DecisionTracePort } from '../../src/contracts/ports/decision/decisionTrace/decisionTracePort.ts';
import type { FailureReflection } from '../../src/contracts/ports/memory/failureReflection.ts';
import type { FailureReflectionPort } from '../../src/contracts/ports/memory/failureReflection/failureReflectionPort.ts';
import type { ProcessRewardPort } from '../../src/contracts/ports/memory/processReward/processRewardPort.ts';
import type { StepRewardSample } from '../../src/contracts/ports/memory/processReward/stepRewardSample.ts';
import type { StepRewardStats } from '../../src/contracts/ports/memory/processReward/stepRewardStats.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { SelfVerifyWiring } from '../../src/kernel/adapters/tool/verify/selfVerifyingToolPort/selfVerifyWiring.ts';
import type { VerdictObservation } from '../../src/kernel/adapters/tool/verify/verdictTypes/verdictObservation.ts';

/** 假工作区根（只作为测试命令的 cwd 透传，不触盘）。 */
const ROOT = '/ws/demo';

/** 一次「改了源码」的 edit 调用。 */
const editOf = (id: string, path = 'src/calc.ts'): ToolCall => ({
  id,
  name: 'edit',
  arguments: { path, old_string: 'a', new_string: 'b' },
});

const ctxOf = (sessionId: string, signal?: AbortSignal): ToolContext => ({
  sessionId,
  workspaceRoot: ROOT,
  ...(signal !== undefined ? { signal } : {}),
});

/** 失败输出：失败标题行 + 断言错误 + 指向源码的帧。 */
const FAILING_OUTPUT = [
  '> attestkern@1.0.0 test',
  '',
  ' FAIL  src/calc.test.ts > add',
  'AssertionError: expected 3 to be 2',
  '    at add (src/calc.ts:12:9)',
  '',
  'Tests  1 failed | 3 passed',
].join('\n');

/** 失败输出：帧指向测试文件（供定向测试收窄）。 */
const TEST_FRAME_OUTPUT = [
  ' FAIL  src/calc.test.ts > add',
  'AssertionError: expected 3 to be 2',
  '    at add (src/calc.test.ts:12:9)',
].join('\n');

/** {@link FAILING_OUTPUT} 对应的完整回灌文本（失败摘要 + 位置候选）。 */
const FAILING_NOTE =
  '[自验证回环] 改动源码后自动跑测试未通过（exit=1）：npm test\n' +
  'AssertionError\n' +
  '位置候选（文件:行）：src/calc.ts:12';

/** 脚本化的一次测试结果。 */
interface Scripted {
  readonly exitCode?: number | null | undefined;
  readonly output?: string | undefined;
  readonly timedOut?: boolean | undefined;
  readonly throws?: Error | undefined;
}

/** 一次测试执行的调用参数。 */
interface RunCall {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly sessionId: string;
  readonly signal: AbortSignal | undefined;
}

/** 假测试执行器：按序出队脚本化结果（缺省通过），并记录全部调用参数。 */
class FakeRunner implements TestCommandRunner {
  public readonly calls: RunCall[] = [];
  public readonly queue: Scripted[] = [];

  public async run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
    attemptId?: string,
  ): ReturnType<TestCommandRunner['run']> {
    this.calls.push({ command, cwd, timeoutMs, maxOutputBytes, sessionId, signal });
    const next = this.queue.shift();
    if (next?.throws !== undefined) throw next.throws;
    const exitCode = next?.exitCode;
    return {
      ...(attemptId && { attemptId }),
      exitCode: exitCode === undefined ? 0 : exitCode,
      output: next?.output ?? '',
      timedOut: next?.timedOut === true,
      ...(next === undefined && { confirmedTests: { total: 1, passed: 1, failed: 0 } }),
    };
  }
}

/** 可控时钟。 */
class FakeClock {
  public current = 1_700_000_000_000;
  public readonly now = (): number => this.current;

  /** 推进时间（毫秒）。 */
  public advance(ms: number): void {
    this.current += ms;
  }
}

/** 假决策引擎：按脚本给出可用性 / noul，或抛错。 */
class FakeDecisionEngine implements DecisionEngine {
  public readonly name = 'fake';
  public readonly requests: DecisionRequest[] = [];

  public constructor(
    private readonly script: {
      readonly available?: boolean | undefined;
      readonly noul?: number | undefined;
      readonly throws?: Error | undefined;
    } = {},
  ) {}

  public isAvailable(): boolean {
    return this.script.available !== false;
  }

  public async decide(request: DecisionRequest): Promise<DecisionResponse> {
    this.requests.push(request);
    if (this.script.throws !== undefined) throw this.script.throws;
    return this.script.noul === undefined
      ? { available: false, answers: {} }
      : { available: true, answers: { passTest: { noul: this.script.noul } } };
  }
}

/** 假决策 trace 落盘端口；可切到抛错验证 fail-open。 */
class FakeTracePort implements DecisionTracePort {
  public readonly name = 'fake-trace';
  public readonly recorded: DecisionTrace[] = [];
  public failNow = false;

  public record(trace: DecisionTrace): void {
    if (this.failNow) throw new Error('disk full (simulated)');
    this.recorded.push(trace);
  }
}

/** 假失败反思记忆：按目标重叠召回；可切到抛错验证 fail-open。 */
class FakeReflections implements FailureReflectionPort {
  public readonly remembered: Omit<FailureReflection, 'id' | 'at'>[] = [];
  public readonly recalls: { readonly targets: readonly string[]; readonly limit?: number | undefined }[] = [];
  public failNow = false;

  public async remember(input: Omit<FailureReflection, 'id' | 'at'>): Promise<void> {
    if (this.failNow) throw new Error('storage down (simulated)');
    this.remembered.push(input);
  }

  public async recall(input: { readonly targets: readonly string[]; readonly limit?: number | undefined }): Promise<readonly FailureReflection[]> {
    this.recalls.push(input);
    if (this.failNow) throw new Error('storage down (simulated)');
    return this.remembered
      .filter((entry) => entry.targets.some((target) => input.targets.includes(target)))
      .map((entry, index) => ({ ...entry, id: `r${String(index)}`, at: '2026-12-05T00:00:00.000Z' }));
  }
}

const EMPTY_STATS: StepRewardStats = {
  samples: 0,
  passes: 0,
  passRate: 0,
  withNoul: 0,
  brier: Number.NaN,
  auc: Number.NaN,
  lift: Number.NaN,
};

/** 假过程奖励账本；可切到抛错验证 fail-open。 */
class FakeProcessRewards implements ProcessRewardPort {
  public readonly samples: StepRewardSample[] = [];
  public failNow = false;

  public async record(sample: StepRewardSample): Promise<void> {
    if (this.failNow) throw new Error('ledger down (simulated)');
    this.samples.push(sample);
  }

  public async stats(): Promise<StepRewardStats> {
    return EMPTY_STATS;
  }

  public async predict(): Promise<number> {
    return 0.5;
  }
}

const definitionOf = (name: string): ToolDefinition => ({
  name,
  description: `${name} 工具`,
  parameters: { type: 'object', properties: {} },
});

/** 假内层端口可选提供的能力。 */
interface InnerExtras {
  readonly listDirect?: boolean | undefined;
  readonly unregister?: boolean | undefined;
}

/** 假内层端口：记录收到的调用，按脚本返回结果；可选提供 listDirect / unregister。 */
class InnerPort implements ToolPort {
  public readonly name = 'registry';
  public readonly received: { readonly call: ToolCall; readonly context: ToolContext }[] = [];
  public readonly definitions = [definitionOf('edit'), definitionOf('tool_search')];
  public script: ToolResult = { callId: '', ok: true, output: 'written' };
  public listDirect?: () => readonly ToolDefinition[];
  public unregister?: (toolName: string) => boolean;

  public constructor(extras: InnerExtras = {}) {
    if (extras.listDirect === true) this.listDirect = () => [definitionOf('edit')];
    if (extras.unregister !== undefined) this.unregister = () => extras.unregister === true;
  }

  public list(): readonly ToolDefinition[] {
    return this.definitions;
  }

  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    this.received.push({ call, context });
    return { ...this.script, callId: call.id };
  }
}

/** 装配时可覆盖的项（`policy` 为策略字段的局部覆盖）。 */
type WiringExtra = Partial<Omit<SelfVerifyWiring, 'policy' | 'workspaceRoot' | 'runner'>> & {
  readonly policy?: Partial<SelfVerifyPolicyOptions> | undefined;
};

/** 装配项：缺省「edit 写 .ts 文件才算改源码」、每会话 2 次、冷却 1s、可注入时钟。 */
const wiringOf = (runner: TestCommandRunner, clock: FakeClock, extra: WiringExtra = {}): SelfVerifyWiring => {
  const { policy, ...rest } = extra;
  return {
    policy: SelfVerifyPolicy.from({
      command: 'npm test',
      cooldownMs: 1_000,
      maxRunsPerSession: 2,
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
      maxDigestLines: 5,
      ...policy,
    }),
    workspaceRoot: ROOT,
    runner,
    observeRevision: async () => 'fixture-revision',
    shouldVerify: (toolName, args) =>
      toolName === 'edit' && typeof args['path'] === 'string' && args['path'].endsWith('.ts'),
    now: clock.now,
    ...rest,
  };
};

/** 一套装配好的夹具。 */
interface Rig {
  readonly port: SelfVerifyingToolPort;
  readonly inner: InnerPort;
  readonly runner: FakeRunner;
  readonly clock: FakeClock;
}

const rigOf = (extra: WiringExtra = {}, innerExtras: InnerExtras = {}): Rig => {
  const runner = new FakeRunner();
  const inner = new InnerPort(innerExtras);
  const clock = new FakeClock();
  return { port: new SelfVerifyingToolPort(inner, wiringOf(runner, clock, extra)), inner, runner, clock };
};

test('自验证不将自定义命令、输出回显或启动异常交给模型与反思记录', async () => {
  const marker = 'PRIVATE_ARGUMENT_FIXTURE';
  for (const command of ['node --test --test-name-pattern=' + marker, 'npm test', 'node --test']) {
    for (const outcome of [
      { exitCode: 1, output: 'not ok 1 - ' + marker + '\n at f (' + marker + '.ts:2:1)' },
      { timedOut: true, output: marker }, { throws: new Error('spawn ' + command + marker) },
      { output: '# tests 0\n# pass 0\n' + marker },
    ]) {
      const observed = new FakeReflections();
      const { port, runner } = rigOf({ policy: { command }, reflections: observed });
      runner.queue.push(outcome);
      const result = await port.execute(editOf('edit'), ctxOf('s'));
      assert.equal(runner.calls[0]?.command, command);
      assert.match(String(result.output), /自验证回环/u);
      assert.equal(JSON.stringify([result, port.lastFailure('s'), observed]).includes(marker), false);
    }
  }
});

test('⓪ 对内层透明：端口名 / 工具清单 / 子集 / 反注册原样透传；未接决策引擎时无模式', () => {
  const runner = new FakeRunner();
  const bareInner = new InnerPort();
  const bare = new SelfVerifyingToolPort(bareInner, wiringOf(runner, new FakeClock()));
  assert.equal(bare.name, 'registry');
  assert.equal(bare.list(), bareInner.definitions);
  assert.deepEqual(bare.listDirect(), bareInner.definitions);
  assert.equal(bare.unregister('edit'), false);
  assert.equal(bare.verdictMode, undefined);
  assert.equal(bare.verdictReady, false);

  const richInner = new InnerPort({ listDirect: true, unregister: true });
  const rich = new SelfVerifyingToolPort(richInner, wiringOf(runner, new FakeClock()));
  assert.equal(rich.list(), richInner.definitions);
  assert.deepEqual(rich.listDirect(), [definitionOf('edit')]);
  assert.equal(rich.unregister('edit'), true);
  assert.equal(runner.calls.length, 0);
});

test('① 触发条件：工具失败 / 非改源码的调用不触发；调用与上下文原样交给内层，结果逐字段不变', async () => {
  const { port, inner, runner } = rigOf();

  inner.script = { callId: '', ok: false, error: 'boom' };
  assert.deepEqual(await port.execute(editOf('c1'), ctxOf('s1')), { callId: 'c1', ok: false, error: 'boom' });

  inner.script = { callId: '', ok: true, output: 'listed' };
  const read = { id: 'c2', name: 'read_file', arguments: { path: 'src/calc.ts' } };
  assert.deepEqual(await port.execute(read, ctxOf('s1')), { callId: 'c2', ok: true, output: 'listed' });
  assert.deepEqual(await port.execute(editOf('c3', 'notes.md'), ctxOf('s1')), { callId: 'c3', ok: true, output: 'listed' });

  assert.equal(runner.calls.length, 0);
  const context = ctxOf('s1');
  assert.deepEqual(
    inner.received.map((item) => [item.call.id, item.context]),
    [
      ['c1', context],
      ['c2', context],
      ['c3', context],
    ],
  );
});

test('② 测试通过即静默：结果逐字不变；执行器拿到策略与上下文的参数；最近一次失败为空', async () => {
  const { port, runner } = rigOf();
  const controller = new AbortController();
  assert.deepEqual(await port.execute(editOf('c1'), ctxOf('s1', controller.signal)), {
    callId: 'c1',
    ok: true,
    output: 'written',
  });
  assert.deepEqual(runner.calls, [
    { command: 'npm test', cwd: ROOT, timeoutMs: 5_000, maxOutputBytes: 4_096, sessionId: 's1', signal: controller.signal },
  ]);
  assert.equal(port.lastFailure('s1'), undefined);
  assert.equal(port.lastFailure('other'), undefined);
});

test('③ 测试失败：回灌失败类别，隐藏非本次目标的堆栈路径；之后通过即清除', async () => {
  const summary = FAILING_NOTE.split('\n位置候选')[0]!;
  const clock = new FakeClock();
  const path = 'src/index.ts';
  const context = { ...ctxOf('s1'), workspaceRoot: process.cwd() };
  let calls = 0;
  const runner: TestCommandRunner = { run: async (...args: Parameters<TestCommandRunner['run']>) => {
    calls++;
    if (calls === 1) return { exitCode: 1, output: FAILING_OUTPUT, timedOut: false, attemptId: args[6]! };
    return { exitCode: 0, output: '', timedOut: false, attemptId: args[6]!,
      confirmedTests: { total: 1, passed: 1, failed: 0, ...(calls === 3 && { coveredPaths: [path] }) } };
  } };
  const port = new SelfVerifyingToolPort(new InnerPort(), {
    ...wiringOf(runner, clock, { policy: { maxRunsPerSession: 5 } }),
    workspaceRoot: context.workspaceRoot, configuredCommand: 'npm test',
  });
  assert.deepEqual(await port.execute(editOf('c1', path), context), {
    callId: 'c1',
    ok: true,
    output: `written\n\n${summary}`,
  });
  assert.equal(port.lastFailure('s1'), summary);

  clock.advance(1_000);
  assert.deepEqual(await port.execute(editOf('c2', path), context), { callId: 'c2', ok: true, output: 'written' });
  assert.equal(port.lastFailure('s1'), summary);
  clock.advance(1_000);
  assert.deepEqual(await port.execute(editOf('c3', path), context), { callId: 'c3', ok: true, output: 'written' });
  assert.equal(port.lastFailure('s1'), undefined);
});

test('④ 超时 / 无退出码 / 未能执行：各自如实回灌；「未能执行」不算一次验证失败', async () => {
  const { port, runner, clock } = rigOf({ policy: { maxRunsPerSession: 5 } });

  runner.queue.push({ exitCode: null, timedOut: true });
  const timeoutNote = '[自验证回环] 测试命令超时（5000ms）：npm test。请先修复或缩小测试范围。';
  assert.equal((await port.execute(editOf('c1'), ctxOf('s1'))).output, `written\n\n${timeoutNote}`);
  assert.equal(port.lastFailure('s1'), timeoutNote);

  clock.advance(1_000);
  runner.queue.push({ exitCode: null });
  const killed = await port.execute(editOf('c2'), ctxOf('s1'));
  assert.ok(killed.output?.startsWith('written\n\n[自验证回环] 改动源码后自动跑测试未通过（exit=null）：npm test'));
  assert.equal(port.lastFailure('s1'), killed.output?.slice('written\n\n'.length));

  clock.advance(1_000);
  runner.queue.push({ throws: new Error('spawn npm ENOENT') });
  const broken = await port.execute(editOf('c3'), ctxOf('s1'));
  assert.equal(broken.ok, true);
  assert.equal(broken.output, 'written\n\n[自验证回环] 测试命令未能执行：ENOENT');
  assert.equal(port.lastFailure('s1'), killed.output?.slice('written\n\n'.length));
});

test('⑤ 内层结果没有 output 时，回灌直接作为 output', async () => {
  const { port, inner, runner } = rigOf();
  inner.script = { callId: '', ok: true };
  runner.queue.push({ exitCode: 1, output: 'FAIL something broke' });
  assert.deepEqual(await port.execute(editOf('c1'), ctxOf('s1')), {
    callId: 'c1',
    ok: true,
    output: '[自验证回环] 改动源码后自动跑测试未通过（exit=1）：npm test\n请在宿主端查看验证详情。',
  });
});

test('⑥ 冷却：冷却期内不重复跑测试（也不回灌任何提示），到点才恢复', async () => {
  const { port, runner, clock } = rigOf({ policy: { maxRunsPerSession: 10 } });
  await port.execute(editOf('c1'), ctxOf('s1'));
  assert.equal(runner.calls.length, 1);

  clock.advance(999);
  assert.deepEqual(await port.execute(editOf('c2'), ctxOf('s1')), { callId: 'c2', ok: true, output: 'written' });
  assert.equal(runner.calls.length, 1);

  clock.advance(1);
  await port.execute(editOf('c3'), ctxOf('s1'));
  assert.equal(runner.calls.length, 2);
});

test('⑦ 每会话次数预算：用尽即停（冷却到了也不跑），且各会话互不占额', async () => {
  const { port, runner, clock } = rigOf();
  await port.execute(editOf('c1'), ctxOf('s1'));
  clock.advance(1_000);
  await port.execute(editOf('c2'), ctxOf('s1'));
  clock.advance(1_000);
  assert.deepEqual(await port.execute(editOf('c3'), ctxOf('s1')), { callId: 'c3', ok: true, output: 'written' });
  assert.deepEqual(runner.calls.map((call) => call.sessionId), ['s1', 's1']);

  await port.execute(editOf('c4'), ctxOf('s2'));
  assert.deepEqual(runner.calls.map((call) => call.sessionId), ['s1', 's1', 's2']);
});

test('⑧ 定向测试：记住失败文件 ⇒ 下次收窄命令先跑那一批 ⇒ 跑通（或失败里没有文件）即回全量', async () => {
  const { port, runner, clock } = rigOf({ policy: { maxRunsPerSession: 10 } });
  const outcomes: readonly string[] = [TEST_FRAME_OUTPUT, TEST_FRAME_OUTPUT, '', 'not ok 1 - no frame here', ''];
  for (const [index, output] of outcomes.entries()) {
    runner.queue.push({ exitCode: output === '' ? 0 : 1, output });
    await port.execute(editOf(`c${String(index)}`), ctxOf('s1'));
    clock.advance(1_000);
  }
  assert.deepEqual(runner.calls.map((call) => call.command), [
    'npm test',
    'npm test -- src/calc.test.ts',
    'npm test -- src/calc.test.ts',
    'npm test',
    'npm test',
  ]);
});

test('⑨ 会话表有界：超过容量明确拒绝，新会话不能使旧会话预算重新起算', async () => {
  const { port, runner } = rigOf({ policy: { maxRunsPerSession: 1 } });
  const limit = SelfVerifyingToolPort.MAX_TRACKED_SESSIONS;
  for (let index = 0; index <= limit; index += 1) {
    await port.execute(editOf(`c${String(index)}`), ctxOf(`s${String(index)}`));
  }
  assert.equal(runner.calls.length, limit);
  const denied = await port.execute(editOf('extra'), ctxOf('extra'));
  assert.match(String(denied.output), /容量不足/u);

  // s1 仍在表内且额度已用尽：不再跑。
  await port.execute(editOf('again-1'), ctxOf('s1'));
  assert.equal(runner.calls.length, limit);

  // 最早登记的两个会话也不能通过新会话挤占恢复额度。
  await port.execute(editOf('again-0'), ctxOf('s0'));
  await port.execute(editOf('again-1'), ctxOf('s1'));
  assert.equal(runner.calls.length, limit);
});

test('⑩ 假完成探测：未完成原因追加回灌（哪怕测试通过）；探测抛错或无发现 ⇒ 静默，测试照跑', async () => {
  const seen: { readonly toolName: string; readonly path: unknown }[] = [];
  let reason: string | undefined = '新函数 add 还没有调用方';
  const probing = rigOf({
    probeFakeCompletion: (toolName, args) => {
      seen.push({ toolName, path: args['path'] });
      return reason;
    },
  });
  assert.equal(
    (await probing.port.execute(editOf('c1'), ctxOf('s1'))).output,
    'written\n\n[自验证·假完成探测] 新函数 add 还没有调用方',
  );
  assert.deepEqual(seen, [{ toolName: 'edit', path: 'src/calc.ts' }]);

  probing.clock.advance(1_000);
  reason = undefined;
  assert.deepEqual(await probing.port.execute(editOf('c2'), ctxOf('s1')), { callId: 'c2', ok: true, output: 'written' });

  const throwing = rigOf({ probeFakeCompletion: () => { throw new Error('checklist unavailable'); } });
  assert.deepEqual(await throwing.port.execute(editOf('c1'), ctxOf('s1')), { callId: 'c1', ok: true, output: 'written' });
  assert.equal(throwing.runner.calls.length, 1);
});

test('⑪ 失败反思：测试失败后按目标记忆；下次改到同一文件先回灌历史教训（标注不是当前真值）', async () => {
  const reflections = new FakeReflections();
  const { port, runner, clock } = rigOf({ reflections, policy: { maxRunsPerSession: 5 } });

  runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT });
  await port.execute(editOf('c1'), ctxOf('s1'));
  assert.deepEqual(reflections.remembered, [
    { toolName: 'edit', targets: ['src/calc.ts'], command: 'npm test', exitCode: 1, digest: FAILING_NOTE },
  ]);

  clock.advance(1_000);
  const recalled = await port.execute(editOf('c2'), ctxOf('s1'));
  assert.equal(
    recalled.output,
    'written\n\n[历史失败反思] 同一目标上次验证失败：[edit exit=1] [自验证回环] 改动源码后自动跑测试未通过（exit=1）：npm test（仅供定位，不是当前真值）',
  );
  // 测试通过不写新反思。
  assert.equal(reflections.remembered.length, 1);

  clock.advance(1_000);
  assert.deepEqual(await port.execute(editOf('c3', 'src/other.ts'), ctxOf('s1')), { callId: 'c3', ok: true, output: 'written' });
  assert.deepEqual(reflections.recalls, [
    { targets: ['src/calc.ts'], limit: 2 },
    { targets: ['src/calc.ts'], limit: 2 },
    { targets: ['src/other.ts'], limit: 2 },
  ]);

  // 记忆端口抛错 ⇒ 不影响工具结果，测试照跑。
  reflections.failNow = true;
  clock.advance(1_000);
  runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT });
  const degraded = await port.execute(editOf('c4'), ctxOf('s1'));
  assert.equal(degraded.output, `written\n\n${FAILING_NOTE}`);
});

test('⑫ verdict：shadow 只观测不回灌；enforce 回灌预判；引擎不可用 / 抛错 / 无答案 ⇒ fail-open', async () => {
  const observations: VerdictObservation[] = [];
  const observer = (observation: VerdictObservation): void => {
    observations.push(observation);
  };

  const shadowEngine = new FakeDecisionEngine({ noul: 0.8 });
  const shadow = rigOf({ verdictPredictor: shadowEngine, verdictObserver: observer, verdictMode: 'shadow' });
  assert.equal(shadow.port.verdictMode, 'shadow');
  assert.equal(shadow.port.verdictReady, true);
  assert.deepEqual(await shadow.port.execute(editOf('c1'), ctxOf('s1')), { callId: 'c1', ok: true, output: 'written' });
  assert.deepEqual(observations, [{ sessionId: 's1', toolName: 'edit', noul: 0.8, available: true }]);
  assert.equal(shadowEngine.requests[0]?.questions['passTest']?.kind, 'noul');
  assert.match(shadowEngine.requests[0]?.state ?? '', /^tool=edit; args=/);

  const enforcing = (engine: FakeDecisionEngine): Rig => rigOf({ verdictPredictor: engine, verdictObserver: observer, verdictMode: 'enforce' });
  const noulNote = 'written\n\n[自验证·Laya预判] System-1 预判本次源码改动会跑通既有测试的概率 p=0.80（仅供参考，不替代真实测试结果）';
  assert.equal((await enforcing(new FakeDecisionEngine({ noul: 0.8 })).port.execute(editOf('c2'), ctxOf('s1'))).output, noulNote);

  for (const [id, engine] of [
    ['c3', new FakeDecisionEngine({ available: false })],
    ['c4', new FakeDecisionEngine({ throws: new Error('onnx session crashed') })],
    ['c5', new FakeDecisionEngine()],
  ] as const) {
    const rig = enforcing(engine);
    assert.deepEqual(await rig.port.execute(editOf(id), ctxOf('s1')), { callId: id, ok: true, output: 'written' }, id);
    // 引擎本身仍然跑到了测试；坏掉的只是预判。
    assert.equal(rig.runner.calls.length, 1, id);
  }

  // 观测回调抛错同样静默。
  const noisy = rigOf({ verdictPredictor: new FakeDecisionEngine({ noul: 0.3 }), verdictObserver: () => { throw new Error('telemetry down'); } });
  assert.deepEqual(await noisy.port.execute(editOf('c6'), ctxOf('s1')), { callId: 'c6', ok: true, output: 'written' });
});

test('⑬ 配对 trace：仅当引擎启用（有模式）且接了落盘端口才记录；预判与真实结果配对；落盘抛错不影响主流程', async () => {
  const quiet = new FakeTracePort();
  const unmodeled = rigOf({ verdictPredictor: new FakeDecisionEngine({ noul: 0.8 }), verdictTrace: quiet });
  await unmodeled.port.execute(editOf('c1'), ctxOf('s1'));
  assert.equal(quiet.recorded.length, 0);

  const trace = new FakeTracePort();
  trace.failNow = true;
  const traced = rigOf({ verdictPredictor: new FakeDecisionEngine({ noul: 0.8 }), verdictTrace: trace, verdictMode: 'shadow' });
  assert.deepEqual(await traced.port.execute(editOf('c1'), ctxOf('s1')), { callId: 'c1', ok: true, output: 'written' });

  trace.failNow = false;
  traced.runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT });
  traced.clock.advance(1_000);
  await traced.port.execute(editOf('c2'), ctxOf('s1'));
  // 冷却期内没跑测试：仍记一条（testRan=false），且没有真实结果。
  await traced.port.execute(editOf('c3'), ctxOf('s1'));
  const paired = { sessionId: 's1', toolName: 'edit', mode: 'shadow', noul: 0.8, available: true } as const;
  assert.deepEqual(trace.recorded, [
    { ...paired, testRan: true, testPassed: false, testExitCode: 1, at: 1_700_000_001_000 },
    { ...paired, testRan: false, testPassed: undefined, testExitCode: undefined, at: 1_700_000_001_000 },
  ]);
});

test('⑮ 调用期 ctx 根优先：子代理隔离树里的写用隔离树跑测试（R4/p19-2）', async () => {
  const { port, runner } = rigOf({ policy: { maxRunsPerSession: 5 } });
  const childRoot = '/ws/demo/.attestkern-worktrees/wt-1';
  await port.execute(editOf('c1'), { sessionId: 's-child', workspaceRoot: childRoot });
  assert.equal(runner.calls[0]?.cwd, childRoot, '测试 cwd 必须取 ctx 根，而不是装配期根');
});

test('⑯ exit 0 + 零测试 ⇒ 记失败（R4/p19-3：status 闸门不再被绕过）', async () => {
  const { port, runner } = rigOf({ policy: { maxRunsPerSession: 5 } });
  runner.queue.push({ exitCode: 0, output: '# tests 0\n# pass 0\n' });
  const result = await port.execute(editOf('c1'), ctxOf('s1'));
  assert.equal(result.ok, true, '工具本身成功；验证结论只经回灌与 lastFailure 表达');
  assert.match(String(result.output), /零测试/u);
  assert.match(String(port.lastFailure('s1')), /零测试/u);
});

test('⑰ 预算耗尽明确记录未跑原因，保留此前失败，不能用无关改动消除失败', async () => {
  const { port, runner, clock } = rigOf({ policy: { maxRunsPerSession: 1 } });
  const current = port.verificationSource();
  runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT });
  await port.execute(editOf('c1'), ctxOf('s1'));
  assert.match(String(port.lastFailure('s1')), /自动跑测试未通过/u);

  clock.advance(1_000);
  const next = await port.execute(editOf('c2', 'other.ts'), ctxOf('s1'));
  assert.equal(port.lastFailure('s1'), FAILING_NOTE);
  assert.equal(current('s1', ROOT)?.reason, 'budget-exhausted');
  assert.equal(current('s1', ROOT)?.previous?.state, 'failed');
  assert.match(String(next.output), /预算已用尽/u);
  assert.match(String(next.output), /未被验证/u);
});

test('仅有退出码、未经确认的输出、命令期间版本变更不能记为正奖励或消除前次失败', async () => {
  const processRewards = new FakeProcessRewards();
  let revision = 0;
  const { port, runner, clock } = rigOf({
    processRewards, policy: { maxRunsPerSession: 4 },
    observeRevision: async () => runner.calls.length < 3 ? 'stable' : String(++revision),
  });
  runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT }, { exitCode: 0 },
    { exitCode: 0, output: '# tests 1\n# pass 1\n# fail 0' });
  const read = port.verificationSource();
  for (const state of ['failed', 'inconclusive', 'stale', 'stale']) {
    await port.execute(editOf(state), ctxOf('s1'));
    assert.equal(read('s1', ROOT)?.state, state);
    assert.equal(port.lastFailure('s1'), FAILING_NOTE);
    clock.advance(1_000);
  }
  assert.deepEqual(processRewards.samples.map(sample => sample.passed), [false]);
});

test('⑭ 过程奖励：测试实际跑了才记样本（带 noul、真实结果与时钟）；记录抛错 ⇒ 静默', async () => {
  const rewards = new FakeProcessRewards();
  const { port, runner, clock } = rigOf({ processRewards: rewards, verdictPredictor: new FakeDecisionEngine({ noul: 0.8 }), policy: { maxRunsPerSession: 5 } });

  runner.queue.push({ exitCode: null, timedOut: true });
  await port.execute(editOf('c1'), ctxOf('s1'));
  // 冷却期内没跑 ⇒ 不记样本。
  await port.execute(editOf('c2'), ctxOf('s1'));
  assert.deepEqual(rewards.samples, [
    {
      sessionId: 's1',
      toolName: 'edit',
      targets: ['src/calc.ts'],
      noul: 0.8,
      passed: false, scope: 'command',
      exitCode: null,
      at: '2023-11-14T22:13:20.000Z',
    },
  ]);

  clock.advance(1_000);
  await port.execute(editOf('c3'), ctxOf('s1'));
  assert.equal(rewards.samples[1]?.passed, true);
  assert.equal(rewards.samples[1]?.exitCode, 0);

  rewards.failNow = true;
  clock.advance(1_000);
  assert.deepEqual(await port.execute(editOf('c4'), ctxOf('s1')), { callId: 'c4', ok: true, output: 'written' });
  assert.equal(runner.calls.length, 3);
});

test('⑱ 改动目标解析：apply_patch 多文件补丁 ⇒ 目标是补丁里的全部文件（反思与奖励按此归档）', async () => {
  const reflections = new FakeReflections();
  const rewards = new FakeProcessRewards();
  const patch = [
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,1 +1,1 @@',
    '-x',
    '+y',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -1,1 +1,1 @@',
    '-p',
    '+q',
    '',
  ].join('\n');
  const { port, runner } = rigOf({
    reflections,
    processRewards: rewards,
    shouldVerify: (toolName) => toolName === 'apply_patch',
  });
  runner.queue.push({ exitCode: 1, output: FAILING_OUTPUT });
  await port.execute({ id: 'c1', name: 'apply_patch', arguments: { patch } }, ctxOf('s1'));

  assert.deepEqual(reflections.recalls, [{ targets: ['src/a.ts', 'src/b.ts'], limit: 2 }]);
  assert.equal(reflections.remembered[0]?.targets?.join(','), 'src/a.ts,src/b.ts');
  assert.equal(rewards.samples[0]?.targets.join(','), 'src/a.ts,src/b.ts');
});
