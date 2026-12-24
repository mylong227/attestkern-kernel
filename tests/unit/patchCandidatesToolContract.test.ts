/**
 * patch_candidates 工具契约判据（真文件、真租约、真落盘；测试执行器与决策引擎用假件）。
 *
 * 钉住的行为：候选形状与大小上限、写盘前淘汰的逐候选如实列出、没有测试命令时的明确指引、
 * 「临时写入 → 跑测试 → 恢复原文」全程持锁、只有通过者才写回（`.bak` + 账本基线）、
 * 全部失败候选一个字节不落盘、平局裁决（体量 > noul > 序号，决策引擎 fail-open）、超时口径，
 * 以及两类并发保护：候选计算后 / 验证期间目标被外部改动时，**既不写候选、也不得拿旧原文
 * 覆盖别人的改动**（验证期间的改动留档到 `.attestkern/patch-candidates/`，不占用 `.bak`）。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PatchCandidatesTool } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import {
  WorkspaceFileCoordinator,
  type FileWriteLease,
} from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { log } from '../../src/kernel/util/logger.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import type { DecisionEngine } from '../../src/contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionRequest } from '../../src/contracts/ports/decision/decisionEngine/decisionRequest.ts';
import type { DecisionResponse } from '../../src/contracts/ports/decision/decisionEngine/decisionResponse.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../src/contracts/ports/runtime/testRunOutcome.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, candidates: unknown, timeoutMs?: unknown): ToolCall => ({
  id,
  name: 'patch_candidates',
  arguments: timeoutMs === undefined ? { candidates } : { candidates, timeout_ms: timeoutMs },
});

const BROKEN_LINE = 'export const add = (a: number, b: number): number => a - b;';
const PLUS_LINE = 'export const add = (a: number, b: number): number => a + b;';
const SWAPPED_LINE = 'export const add = (a: number, b: number): number => b + a;';
const VERBOSE_LINE = 'export const add = (a: number, b: number): number => Number(a) + Number(b); // widen on purpose';

/** 原始（有缺陷）文件：单行。 */
const BROKEN = `${BROKEN_LINE}\n`;

/** 另一位会话写入的内容（与任何候选都不相交）。 */
const EXTERNAL = 'export const add = (a: number, b: number): number => sum([a, b]);\n';

/** 单行替换补丁（unified diff）。 */
const replaceLine = (file: string, oldLine: string, newLine: string): string =>
  [`--- a/${file}`, `+++ b/${file}`, `@@ -1,1 +1,1 @@`, `-${oldLine}`, `+${newLine}`, ''].join('\n');

/** 新建文件补丁（不存在的目标 → 若干行）。 */
const createFile = (file: string, lines: readonly string[]): string =>
  ['--- /dev/null', `+++ b/${file}`, `@@ -0,0 +1,${String(lines.length)} @@`, ...lines.map((line) => `+${line}`), ''].join('\n');

/** 把 calc.ts 的缺陷行换成指定行。 */
const patchOf = (newLine: string): string => replaceLine('calc.ts', BROKEN_LINE, newLine);

const exists = async (path: string): Promise<boolean> =>
  readFile(path, 'utf8').then(
    () => true,
    () => false,
  );

/** 策略：固定的测试命令 / 5s 超时 / 4 KiB 输出上限（不读环境、不探测仓库）。 */
const policyOf = (): SelfVerifyPolicy =>
  SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 });

/** 在临时工作区内放一个 calc.ts 执行，并在收尾时清掉协调器缓存。 */
const withTemp = async <T>(fn: (dir: string, file: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-pc-'));
  try {
    await writeFile(join(dir, 'calc.ts'), BROKEN, 'utf8');
    return await fn(dir, join(dir, 'calc.ts'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

/** 工作区内的留档目录（测试运行期间目标被改动时，恢复前的内容落在这里）。 */
const ARCHIVE_ROOT = (dir: string): string => join(dir, '.attestkern', 'patch-candidates');

/** 列出留档目录下的文件名（目录不存在时为空）。 */
const listArchives = async (dir: string): Promise<string[]> =>
  readdir(ARCHIVE_ROOT(dir)).catch(() => []);

/** 试跑崩溃恢复日志目录（R3-U4）。 */
const JOURNAL_ROOT = (dir: string): string => join(dir, '.attestkern', 'patch-candidates-journal');

/** 列出恢复日志文件名（目录不存在时为空）。 */
const listJournals = async (dir: string): Promise<string[]> =>
  readdir(JOURNAL_ROOT(dir)).catch(() => []);

/** 接管 `log.warn` 收集告警事件名（用完必须在 finally 里 `restore()`）。 */
const captureWarnings = (): { readonly events: readonly string[]; readonly restore: () => void } => {
  const events: string[] = [];
  const original = log.warn;
  log.warn = (msg: string): void => {
    events.push(msg);
  };
  return { events, restore: () => { log.warn = original; } };
};

/** 脚本化的一次测试结果（按调用顺序出队）。 */
interface Scripted {
  readonly exitCode: number | null;
  readonly timedOut?: boolean | undefined;
  readonly truncated?: boolean | undefined;
}

/** 一次测试执行时观察到的现场。 */
interface Observed {
  readonly content: string | undefined;
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly sessionId: string;
  readonly signal: AbortSignal | undefined;
}

/** 假测试执行器：按序返回脚本化结果，并记录每次执行时目标文件的真实内容与调用参数。 */
class FakeRunner implements TestCommandRunner {
  public readonly observed: Observed[] = [];
  /** 每次执行时的旁路动作（模拟测试运行期间发生的磁盘读写）。 */
  public duringRun: (() => Promise<void>) | undefined;
  private cursor = 0;

  public constructor(
    private readonly watch: string,
    private readonly scripted: readonly Scripted[],
  ) {}

  public async run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
  ): Promise<TestRunOutcome> {
    this.observed.push({
      content: await readFile(this.watch, 'utf8').catch(() => undefined),
      command,
      cwd,
      timeoutMs,
      maxOutputBytes,
      sessionId,
      signal,
    });
    if (this.duringRun !== undefined) await this.duringRun();
    const next = this.scripted[this.cursor];
    this.cursor += 1;
    return {
      exitCode: next === undefined ? 1 : next.exitCode,
      output: '',
      timedOut: next?.timedOut === true,
      ...(next?.truncated === true ? { truncated: true } : {}),
    };
  }
}

/** 假决策引擎的脚本：可用性 / 是否抛错 / 按序给出的 noul。 */
interface EngineBehaviour {
  readonly available?: boolean | undefined;
  readonly throwNow?: boolean | undefined;
  readonly nouls?: readonly ScriptedNoul[] | undefined;
}

/** 假决策引擎：按序给出 noul；`unavailable` 表示整次决策不可用，`none` 表示该题无答案。 */
type ScriptedNoul = number | 'unavailable' | 'none';

class FakeDecisionEngine implements DecisionEngine {
  public readonly name = 'fake';
  public readonly requests: DecisionRequest[] = [];

  public constructor(private readonly behaviour: EngineBehaviour) {}

  public isAvailable(): boolean {
    return this.behaviour.available !== false;
  }

  public async decide(request: DecisionRequest): Promise<DecisionResponse> {
    this.requests.push(request);
    if (this.behaviour.throwNow === true) throw new Error('backend down (simulated)');
    const noul = this.behaviour.nouls?.[this.requests.length - 1] ?? 'none';
    if (noul === 'unavailable') return { available: false, answers: {} };
    if (noul === 'none') return { available: true, answers: {} };
    return { available: true, answers: { passTest: { noul } } };
  }
}

type WithWriteMany = <T>(
  absolutePaths: readonly string[],
  task: (leases: ReadonlyMap<string, FileWriteLease>) => Promise<T>,
  options: { readonly signal?: AbortSignal | undefined },
) => Promise<T>;

/**
 * 在工具每次申请成批写锁之前介入（`beforeLock` 收到从 0 起的调用序号：每个候选验证一次，
 * 胜出候选写回一次）。只作用于本工作区的协调器缓存实例，结束后还原。
 */
const withLockSeam = async <T>(
  root: string,
  beforeLock: (attempt: number) => Promise<void>,
  fn: () => Promise<T>,
): Promise<T> => {
  const coordinator = WorkspaceFileCoordinator.of(root);
  const slot = coordinator as unknown as { withWriteMany?: WithWriteMany };
  const real = (slot.withWriteMany ?? coordinator.withWriteMany).bind(coordinator) as WithWriteMany;
  let attempt = 0;
  slot.withWriteMany = (paths, task, options) => {
    const current = attempt;
    attempt += 1;
    return beforeLock(current).then(() => real(paths, task, options));
  };
  try {
    return await fn();
  } finally {
    delete slot.withWriteMany;
  }
};

test('⓪ 工具定义：名称 patch_candidates，必填 candidates（2–3 元字符串数组），可选 timeout_ms', () => {
  const definition = new PatchCandidatesTool(process.cwd()).definition;
  assert.equal(definition.name, 'patch_candidates');
  assert.deepEqual(Object.keys(definition.parameters.properties ?? {}), ['candidates', 'timeout_ms']);
  assert.deepEqual(definition.parameters.required, ['candidates']);
  const schema = definition.parameters.properties?.['candidates'];
  assert.ok(typeof schema === 'object' && schema !== null);
  assert.deepEqual(schema, {
    type: 'array',
    items: { type: 'string' },
    minItems: 2,
    maxItems: 3,
    description: (schema as { readonly description?: unknown }).description,
  });
});

test('① 候选形状：不是 2–3 元字符串数组、空白项、超过 128 KiB ⇒ 一律拒绝，不读盘不跑测试', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, []);
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const shape = 'candidates 必须是 2–3 元字符串数组（每项一份 unified diff）';
    for (const [id, candidates] of [['c1', 'x'], ['c2', ['x']], ['c3', ['x', 'y', 'z', 'w']], ['c4', undefined]] as const) {
      assert.deepEqual(await tool.handle(callOf(id, candidates), ctxOf(dir)), { callId: id, ok: false, error: shape }, id);
    }

    const blank = await tool.handle(callOf('c5', [patchOf(PLUS_LINE), '   ']), ctxOf(dir));
    assert.equal(blank.error, '每个候选必须是非空 unified diff 字符串');

    // 上限按字符数计：恰好 128 KiB 不算超限（它会作为「解析失败」被淘汰，而不是被上限拒绝）。
    const atLimit = 'x'.repeat(128 * 1024);
    assert.equal(
      (await tool.handle(callOf('c6', [atLimit, atLimit]), ctxOf(dir))).error,
      `全部候选在写盘前被淘汰：#0 解析失败：patch 缺少 +++ 目标文件头；#1 解析失败：patch 缺少 +++ 目标文件头`,
    );

    const overLimit = await tool.handle(callOf('c7', [patchOf(PLUS_LINE), 'x'.repeat(128 * 1024 + 1)]), ctxOf(dir));
    assert.equal(overLimit.error, '单个候选补丁超过 128 KiB 上限');

    assert.equal(runner.observed.length, 0);
    assert.equal(await readFile(file, 'utf8'), BROKEN);
  });
});

test('② 写盘前淘汰：解析失败 / 越界 / 应用失败 / 读不到目标，逐候选如实列出，一个字节不写', async () => {
  await withTemp(async (dir) => {
    await mkdir(join(dir, 'sub.ts'));
    const runner = new FakeRunner(join(dir, 'calc.ts'), []);
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const noHeader = '#1 解析失败：patch 缺少 +++ 目标文件头';
    const cases: readonly (readonly [string, readonly string[], string])[] = [
      ['c1', ['not a diff', 'nope'], `全部候选在写盘前被淘汰：#0 解析失败：patch 缺少 +++ 目标文件头；${noHeader}`],
      ['c2', ['--- a/calc.ts\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x\n', 'nope'], `全部候选在写盘前被淘汰：#0 解析失败：patch 目标为 /dev/null（删除文件）尚未支持，请改用 shell；${noHeader}`],
      [
        'c3',
        [replaceLine('../evil.ts', 'x', 'y'), 'nope'],
        `全部候选在写盘前被淘汰：#0 路径越界：../evil.ts；${noHeader}`,
      ],
      [
        'c4',
        [replaceLine('calc.ts', 'WRONG', 'y'), 'nope'],
        `全部候选在写盘前被淘汰：#0 应用失败：calc.ts: 第 1 行附近上下文不匹配（已尝试 ±200 行偏移，并容忍行尾空白与行号前缀差异）。请先用 read_file 复核目标区域。；${noHeader}`,
      ],
    ];
    for (const [id, candidates, error] of cases) {
      assert.deepEqual(await tool.handle(callOf(id, candidates), ctxOf(dir)), { callId: id, ok: false, error }, id);
    }

    // 目录当目标：读不到就是读不到，如实带出原始错误。
    const directory = await tool.handle(callOf('c5', [replaceLine('sub.ts', 'x', 'y'), 'nope']), ctxOf(dir));
    assert.match(directory.error ?? '', /^全部候选在写盘前被淘汰：#0 读取目标失败：sub\.ts（EISDIR/);

    assert.equal(runner.observed.length, 0);
    assert.equal(await readFile(join(dir, 'calc.ts'), 'utf8'), BROKEN);
  });
});

test('③ 没有测试命令也没有配置策略 ⇒ 明确指向 selfVerify 或配置命令，不写盘', async () => {
  await withTemp(async (dir, file) => {
    const result = await new PatchCandidatesTool(dir).handle(callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]), ctxOf(dir));
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error: '仓库没有可探测的测试命令；请启用 selfVerify 或配置测试命令',
    });
    assert.equal(await readFile(file, 'utf8'), BROKEN);
  });
});

test('④ 有策略但没有受控执行器 ⇒ 每候选「未配置受控验证执行器」，工作区不变', async () => {
  await withTemp(async (dir, file) => {
    const result = await new PatchCandidatesTool(dir, { policy: policyOf() }).handle(
      callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error:
        '全部候选均未通过真实测试，工作区已恢复原状：' +
        '#0 未配置受控验证执行器；#1 未配置受控验证执行器',
    });
    assert.equal(await readFile(file, 'utf8'), BROKEN);
  });
});

test('⑤ 胜出候选落盘：测试期间磁盘确实是候选内容；只有通过者写回，.bak 留原文，账本基线推进', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 0 }]);
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const result = await tool.handle(callOf('c', [patchOf(VERBOSE_LINE), patchOf(PLUS_LINE)]), ctxOf(dir, 's7'));
    assert.deepEqual(result, {
      callId: 'c',
      ok: true,
      output: '已选候选 #1（#0 FAIL exit=1；#1 PASS exit=0）\n写回文件：calc.ts\n',
    });

    // 每次测试看到的都是「该候选」的内容，且调用参数来自策略与上下文。
    assert.deepEqual(
      runner.observed.map((item) => item.content),
      [`${VERBOSE_LINE}\n`, `${PLUS_LINE}\n`],
    );
    assert.deepEqual(
      runner.observed.map((item) => [item.command, item.cwd, item.timeoutMs, item.maxOutputBytes, item.sessionId]),
      [
        ['npm test', dir, 5_000, 4_096, 's7'],
        ['npm test', dir, 5_000, 4_096, 's7'],
      ],
    );

    assert.equal(await readFile(file, 'utf8'), `${PLUS_LINE}\n`);
    assert.equal(await readFile(`${file}.bak`, 'utf8'), BROKEN);
    assert.equal(WorkspaceFileCoordinator.of(dir).ledger.changedSince(file, `${PLUS_LINE}\n`, 's7'), false);
  });
});

test('⑥ 全部未通过 ⇒ 一个字节不落盘：失败 / 超时 / 输出截断 / 无退出码各自如实摘要', async () => {
  await withTemp(async (dir, file) => {
    const outcomes: readonly (readonly [readonly Scripted[], string])[] = [
      [[{ exitCode: 1 }, { exitCode: null, timedOut: true }], '#0 失败（exit=1，truncated=false）；#1 超时（5000ms）'],
      [[{ exitCode: 0, truncated: true }, { exitCode: null }], '#0 失败（exit=0，truncated=true）；#1 失败（exit=null，truncated=false）'],
    ];
    for (const [index, [scripted, summary]] of outcomes.entries()) {
      const runner = new FakeRunner(file, scripted);
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf(`c${String(index)}`, [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.deepEqual(result, {
        callId: `c${String(index)}`,
        ok: false,
        error: `全部候选均未通过真实测试，工作区已恢复原状：${summary}`,
      });
      assert.equal(runner.observed.length, 2);
      assert.equal(await readFile(file, 'utf8'), BROKEN);
      assert.equal(await exists(`${file}.bak`), false);
    }
  });
});

test('⑦ 候选验证全程持锁：测试运行期间别的会话经协调器读不到临时的候选内容', async () => {
  await withTemp(async (dir, file) => {
    const coordinator = WorkspaceFileCoordinator.of(dir);
    const probe: Promise<string>[] = [];
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    runner.duringRun = async () => {
      probe.push(coordinator.withRead(file, (lease) => lease.readText()));
    };
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(await Promise.all(probe), [BROKEN, BROKEN]);
    assert.equal(await readFile(file, 'utf8'), BROKEN);
  });
});

test('⑧ 平局裁决（无决策引擎）：都通过 ⇒ 改动体量小者胜；同体量 ⇒ 序号在前者胜', async () => {
  await withTemp(async (dir, file) => {
    const passing = (): PatchCandidatesTool => new PatchCandidatesTool(dir, { policy: policyOf(), runner: new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]) });
    const smaller = await passing().handle(callOf('c1', [patchOf(VERBOSE_LINE), patchOf(PLUS_LINE)]), ctxOf(dir));
    assert.equal(smaller.output, '已选候选 #1（#0 PASS exit=0；#1 PASS exit=0）\n写回文件：calc.ts\n');
    assert.equal(await readFile(file, 'utf8'), `${PLUS_LINE}\n`);

    await writeFile(file, BROKEN, 'utf8');
    const first = await passing().handle(callOf('c2', [patchOf(SWAPPED_LINE), patchOf(PLUS_LINE)]), ctxOf(dir));
    assert.equal(first.output, '已选候选 #0（#0 PASS exit=0；#1 PASS exit=0）\n写回文件：calc.ts\n');
    assert.equal(await readFile(file, 'utf8'), `${SWAPPED_LINE}\n`);

    // 只有一个通过时，体量再大也是它（体量只在通过者之间比较）。
    await writeFile(file, BROKEN, 'utf8');
    const only = await new PatchCandidatesTool(dir, {
      policy: policyOf(),
      runner: new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 0 }]),
    }).handle(callOf('c3', [patchOf(PLUS_LINE), patchOf(VERBOSE_LINE)]), ctxOf(dir));
    assert.equal(only.output, '已选候选 #1（#0 FAIL exit=1；#1 PASS exit=0）\n写回文件：calc.ts\n');
  });
});

test('⑨ 同体量平局 + 决策引擎：noul 高者胜；不可用 / 抛错 / 答案非法 ⇒ 回落序号（fail-open）', async () => {
  await withTemp(async (dir, file) => {
    const tie = [patchOf(SWAPPED_LINE), patchOf(PLUS_LINE)];
    const cases: readonly (readonly [string, EngineBehaviour, number])[] = [
      ['c1', { nouls: [0.2, 0.9] }, 1],
      ['c2', { nouls: [0.9, 0.2] }, 0],
      ['c3', { nouls: [Number.NaN, 0.2] }, 1],
      ['c4', { nouls: ['none', 'none'] }, 0],
      ['c5', { nouls: ['unavailable', 'unavailable'] }, 0],
      ['c6', { available: false }, 0],
      ['c7', { throwNow: true }, 0],
    ];
    for (const [id, behaviour, chosen] of cases) {
      await writeFile(file, BROKEN, 'utf8');
      const engine = new FakeDecisionEngine(behaviour);
      const result = await new PatchCandidatesTool(dir, {
        policy: policyOf(),
        runner: new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]),
        decisionEngine: engine,
      }).handle(callOf(id, tie), ctxOf(dir));
      assert.equal(result.output, `已选候选 #${String(chosen)}（#0 PASS exit=0；#1 PASS exit=0）\n写回文件：calc.ts\n`, id);
      // 引擎不可用时根本不问；可用（或抛错）时每个平局候选各问一次，且只问 noul。
      assert.equal(engine.requests.length, behaviour.available === false ? 0 : 2, id);
      if (engine.requests.length > 0) {
        const request = engine.requests[0];
        assert.equal(request?.questions['passTest']?.kind, 'noul');
        assert.match(request?.state ?? '', /^candidate patch \(0 chars changed\):\n/);
      }
    }
  });
});

test('延后检测测试命令时，候选验证使用各自工具创建时的超时', async () => {
  await withTemp(async (dir, file) => {
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    for (const timeoutMs of [2_000, 7_000]) {
      const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
      const tool = KernelEnv.withSnapshot({ [ENV.selfVerifyTimeoutMs]: String(timeoutMs) }, () =>
        new PatchCandidatesTool(dir, { runner }));
      await KernelEnv.withSnapshot({ [ENV.selfVerifyTimeoutMs]: '9000' }, () =>
        tool.handle(callOf('timeout', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]), ctxOf(dir)));
      assert.deepEqual(runner.observed.map(item => item.timeoutMs), [timeoutMs, timeoutMs]);
    }
  });
});

test('⑩ 超时口径：缺省取策略；显式值下限 1s、封顶策略超时；非正数回落策略；原样传给执行器', async () => {
  await withTemp(async (dir, file) => {
    const cases: readonly (readonly [unknown, number])[] = [
      [undefined, 5_000],
      [3_000, 3_000],
      [500, 1_000],
      [20_000, 5_000],
      [10_000_000, 5_000],
      [-5, 5_000],
      ['abc', 5_000],
    ];
    for (const [index, [requested, effective]] of cases.entries()) {
      await writeFile(file, BROKEN, 'utf8');
      const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]);
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf(`c${String(index)}`, [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)], requested),
        ctxOf(dir),
      );
      assert.equal(result.ok, true, String(requested));
      assert.deepEqual(runner.observed.map((item) => item.timeoutMs), [effective, effective], String(requested));
    }

    // 超时摘要里报的是「实际生效」的超时，不是模型给的原始值。
    await writeFile(file, BROKEN, 'utf8');
    const timedOut = await new PatchCandidatesTool(dir, {
      policy: policyOf(),
      runner: new FakeRunner(file, [{ exitCode: 0, timedOut: true }, { exitCode: 1 }]),
    }).handle(callOf('c9', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)], 500), ctxOf(dir));
    assert.equal(
      timedOut.error,
      '全部候选均未通过真实测试，工作区已恢复原状：#0 超时（1000ms）；#1 失败（exit=1，truncated=false）',
    );
  });
});

test('⑪ 多文件候选：测试期间一并写入；未通过 ⇒ 一并还原；胜出 ⇒ 一并写回（各留 .bak、各推基线）', async () => {
  await withTemp(async (dir, file) => {
    const util = join(dir, 'util.ts');
    await writeFile(util, 'export const tag = "v1";\n', 'utf8');
    const multi = `${patchOf(PLUS_LINE)}${replaceLine('util.ts', 'export const tag = "v1";', 'export const tag = "v2";')}`;

    const failed = new FakeRunner(file, [{ exitCode: 1 }]);
    const failing = await new PatchCandidatesTool(dir, { policy: policyOf(), runner: failed }).handle(
      callOf('c1', [multi, patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(failing.ok, false);
    assert.equal(failed.observed[0]?.content, `${PLUS_LINE}\n`);
    assert.equal(await readFile(file, 'utf8'), BROKEN);
    assert.equal(await readFile(util, 'utf8'), 'export const tag = "v1";\n');

    const passed = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 1 }]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner: passed }).handle(
      callOf('c2', [multi, patchOf(SWAPPED_LINE)]),
      ctxOf(dir, 's2'),
    );
    assert.equal(result.output, '已选候选 #0（#0 PASS exit=0；#1 FAIL exit=1）\n写回文件：calc.ts、util.ts\n');
    assert.equal(await readFile(file, 'utf8'), `${PLUS_LINE}\n`);
    assert.equal(await readFile(util, 'utf8'), 'export const tag = "v2";\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), BROKEN);
    assert.equal(await readFile(`${util}.bak`, 'utf8'), 'export const tag = "v1";\n');
    const ledger = WorkspaceFileCoordinator.of(dir).ledger;
    assert.equal(ledger.changedSince(file, `${PLUS_LINE}\n`, 's2'), false);
    assert.equal(ledger.changedSince(util, 'export const tag = "v2";\n', 's2'), false);
  });
});

test('⑫ 新建文件的候选：未通过 ⇒ 文件不留下；胜出 ⇒ 落盘且没有 .bak', async () => {
  await withTemp(async (dir) => {
    const extra = join(dir, 'extra.ts');
    const other = join(dir, 'other.ts');
    const createExtra = createFile('extra.ts', ['export const extra = 1;', 'export const more = 2;']);
    const createOther = createFile('other.ts', ['export const other = 1;']);

    const failing = new FakeRunner(extra, [{ exitCode: 1 }, { exitCode: 1 }]);
    const failed = await new PatchCandidatesTool(dir, { policy: policyOf(), runner: failing }).handle(
      callOf('c1', [createExtra, createOther]),
      ctxOf(dir),
    );
    assert.equal(failed.ok, false);
    assert.equal(failing.observed[0]?.content, 'export const extra = 1;\nexport const more = 2;\n');
    assert.equal(await exists(extra), false);
    assert.equal(await exists(other), false);

    const passing = new FakeRunner(other, [{ exitCode: 1 }, { exitCode: 0 }]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner: passing }).handle(
      callOf('c2', [createExtra, createOther]),
      ctxOf(dir, 's3'),
    );
    assert.equal(result.output, '已选候选 #1（#0 FAIL exit=1；#1 PASS exit=0）\n写回文件：other.ts\n');
    assert.equal(await readFile(other, 'utf8'), 'export const other = 1;\n');
    assert.equal(await exists(`${other}.bak`), false);
    assert.equal(await exists(extra), false);
    assert.equal(WorkspaceFileCoordinator.of(dir).ledger.changedSince(other, 'export const other = 1;\n', 's3'), false);
  });
});

test('⑬ 写盘前淘汰的候选会出现在成功回报里（通过者照常写回）', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [patchOf(PLUS_LINE), 'nope']),
      ctxOf(dir),
    );
    assert.deepEqual(result, {
      callId: 'c',
      ok: true,
      output: '已选候选 #0（#0 PASS exit=0）\n写回文件：calc.ts\n写盘前淘汰：#1 解析失败：patch 缺少 +++ 目标文件头',
    });
    assert.equal(runner.observed.length, 1);
  });
});

test('⑭ 候选计算后目标被外部改动：不写候选，也**不得**把旧原文写回去覆盖别人的改动', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]);
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const stale = '目标 calc.ts 在候选计算后被修改，已放弃写入（请重读后重发候选）';
    const result = await withLockSeam(
      dir,
      async (attempt) => {
        if (attempt === 0) await writeFile(file, EXTERNAL, 'utf8');
      },
      () => tool.handle(callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]), ctxOf(dir)),
    );
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error: `全部候选均未通过真实测试，工作区已恢复原状：#0 ${stale}；#1 ${stale}`,
    });
    assert.equal(runner.observed.length, 0);
    assert.equal(await readFile(file, 'utf8'), EXTERNAL);
    assert.equal(await exists(`${file}.bak`), false);
    assert.deepEqual(await listArchives(dir), [], '核对不过就不进恢复，也就没有留档');
  });
});

test('⑮ 验证期间目标被外部改动 ⇒ 放弃写回并保留外部改动', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 1 }]);
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    // 第 0、1 次加锁是两个候选的验证；第 2 次是胜出候选的写回。
    const result = await withLockSeam(
      dir,
      async (attempt) => {
        if (attempt === 2) await writeFile(file, EXTERNAL, 'utf8');
      },
      () => tool.handle(callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]), ctxOf(dir)),
    );
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error: '写回候选失败: 目标 calc.ts 在候选验证期间被其他会话修改，已放弃写回',
    });
    assert.equal(runner.observed.length, 2);
    assert.equal(await readFile(file, 'utf8'), EXTERNAL);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑯ 会话已取消 ⇒ 等锁即被拒、不跑测试、不写候选，工作区不变', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      { ...ctxOf(dir), signal: AbortSignal.abort() },
    );
    assert.equal(result.ok, false);
    const cancelled = '未运行：等待 .+ 锁已取消: .+calc\\.ts';
    assert.match(result.error ?? '', new RegExp(`^全部候选均未通过真实测试，工作区已恢复原状：#0 ${cancelled}；#1 ${cancelled}$`));
    assert.equal(runner.observed.length, 0);
    assert.equal(await readFile(file, 'utf8'), BROKEN);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑰ 子智能体上下文根优先；会话取消信号原样传给执行器', async () => {
  await withTemp(async (_dir, configured) => {
    await withTemp(async (isolated, file) => {
      const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 1 }]);
      const controller = new AbortController();
      const result = await new PatchCandidatesTool(configured, { policy: policyOf(), runner }).handle(
        callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        { ...ctxOf(isolated, 'sub-1'), signal: controller.signal },
      );
      assert.equal(result.ok, true);
      assert.equal(await readFile(file, 'utf8'), `${PLUS_LINE}\n`);
      assert.equal(await readFile(configured, 'utf8'), BROKEN);
      assert.deepEqual(runner.observed.map((item) => [item.cwd, item.sessionId, item.signal]), [
        [isolated, 'sub-1', controller.signal],
        [isolated, 'sub-1', controller.signal],
      ]);
    });
  });
});

test('⑱ 验证运行期间目标被绕过锁的外部写入改动 ⇒ 仍恢复原文；窗口内的改动留档到 .attestkern/patch-candidates/ 并在结果里指明', async () => {
  await withTemp(async (dir, file) => {
    // 用户自己的 .bak 不能被留档占用或覆盖。
    await writeFile(`${file}.bak`, 'USER BACKUP\n', 'utf8');
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    // 只有第 0 个候选的测试窗口内发生外部写入；第 1 个候选的窗口内文件没被动过。
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs === 1) await writeFile(file, EXTERNAL, 'utf8');
    };
    const warnings = captureWarnings();
    try {
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.equal(result.ok, false);
      assert.equal(await readFile(file, 'utf8'), BROKEN, '恢复原文是契约（测试自身的副作用同样恢复）');
      assert.equal(await readFile(`${file}.bak`, 'utf8'), 'USER BACKUP\n', '留档不占用 <file>.bak 备份位');
      const archives = await listArchives(dir);
      assert.equal(archives.length, 1);
      assert.match(String(archives[0]), /^calc\.ts\.0\.[0-9a-f]{12}\.bak$/, '按「目标 + 候选序号 + 内容摘要」命名');
      assert.equal(
        await readFile(join(ARCHIVE_ROOT(dir), String(archives[0])), 'utf8'),
        EXTERNAL,
        '被恢复覆盖的窗口内改动留档，不被静默丢弃',
      );
      assert.deepEqual(warnings.events, ['tool.patch_candidates.restore.archived'], '留档必留一条告警');
      assert.ok(
        result.error?.includes('恢复前的内容已留档到 .attestkern/patch-candidates/calc.ts.0.'),
        '失败结果里指明留档路径',
      );
      assert.equal(runner.observed[1]?.content, `${SWAPPED_LINE}\n`, '恢复之后，下一个候选照常在原文上验证');
    } finally {
      warnings.restore();
    }
  });
});

test('⑲ 新建文件的候选在验证期间被改 ⇒ 候选照常参与裁决；窗口内的内容留档（新文件同样不占用 .bak）', async () => {
  await withTemp(async (dir) => {
    const created = join(dir, 'fresh.ts');
    const external = 'export const external = 1;\n';
    const runner = new FakeRunner(created, [{ exitCode: 0 }, { exitCode: 1 }]);
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs === 1) await writeFile(created, external, 'utf8');
    };
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [createFile('fresh.ts', ['export const a = 1;']), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, true);
    assert.equal(await readFile(created, 'utf8'), 'export const a = 1;\n', '胜出的新建候选落盘');
    const archives = await listArchives(dir);
    assert.equal(archives.length, 1);
    assert.match(String(archives[0]), /^fresh\.ts\.0\.[0-9a-f]{12}\.bak$/);
    assert.equal(await readFile(join(ARCHIVE_ROOT(dir), String(archives[0])), 'utf8'), external, '窗口内的内容留档');
    assert.ok(result.output?.includes('恢复前的内容已留档到 .attestkern/patch-candidates/fresh.ts.0.'), '成功结果里指明留档路径');
  });
});

test('⑳ 已有文件 + 候选通过：窗口内改动的留档不会被胜出候选写回时的 .bak 覆盖', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 0 }]);
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs === 1) await writeFile(file, EXTERNAL, 'utf8');
    };
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, true);
    assert.equal(await readFile(file, 'utf8'), `${PLUS_LINE}\n`, '同体量平局按序号取 #0');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), BROKEN, '写回的 .bak 仍是候选原文（写回工具的备份位语义不变）');
    const archives = await listArchives(dir);
    assert.equal(archives.length, 1, '留档不与 .bak 抢位，写回之后仍在');
    assert.equal(await readFile(join(ARCHIVE_ROOT(dir), String(archives[0])), 'utf8'), EXTERNAL);
    assert.ok(result.output?.includes('恢复前的内容已留档到 .attestkern/patch-candidates/calc.ts.0.'), '成功结果里指明留档路径');
  });
});

test('㉑ 窗口内没有改动 ⇒ 不留档、结果不带留档提示、也没有告警', async () => {
  await withTemp(async (dir) => {
    const runner = new FakeRunner(join(dir, 'calc.ts'), [{ exitCode: 1 }, { exitCode: 0 }]);
    const warnings = captureWarnings();
    try {
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.equal(result.ok, true);
      assert.equal(result.output?.includes('留档'), false);
      assert.deepEqual(await listArchives(dir), []);
      assert.deepEqual(warnings.events, []);
    } finally {
      warnings.restore();
    }
  });
});

test('㉒ 留档失败不挡恢复：留档目录写不进去时只告警，原文照常恢复，结果不谎报留档路径', async () => {
  await withTemp(async (dir, file) => {
    // 用一个同名文件占住留档目录：建目录必然失败。
    await mkdir(join(dir, '.attestkern'), { recursive: true });
    await writeFile(join(dir, '.attestkern', 'patch-candidates'), 'not a directory', 'utf8');
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    runner.duringRun = () => writeFile(file, EXTERNAL, 'utf8');
    const warnings = captureWarnings();
    try {
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.equal(await readFile(file, 'utf8'), BROKEN, '留档是附带保护，失败也必须恢复原文');
      assert.deepEqual(warnings.events, ['tool.patch_candidates.restore.archive_failed', 'tool.patch_candidates.restore.archive_failed']);
      assert.equal(result.error?.includes('留档'), false, '没留成档就不谎报留档路径');
    } finally {
      warnings.restore();
    }
  });
});

test('㉓ 新建文件的候选在验证期间被删除 ⇒ 无内容可留档，候选照常参与裁决、不报留档', async () => {
  await withTemp(async (dir) => {
    const created = join(dir, 'fresh.ts');
    const runner = new FakeRunner(created, [{ exitCode: 0 }, { exitCode: 1 }]);
    runner.duringRun = () => rm(created, { force: true });
    const warnings = captureWarnings();
    try {
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf('c', [createFile('fresh.ts', ['export const a = 1;']), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.equal(result.ok, true);
      assert.equal(await readFile(created, 'utf8'), 'export const a = 1;\n', '胜出的新建候选照常落盘');
      assert.deepEqual(await listArchives(dir), []);
      assert.deepEqual(warnings.events, []);
    } finally {
      warnings.restore();
    }
  });
});

test('㉔ 执行器改了目标之后抛错 ⇒ 留档信息跟到「未运行」这条出口上，原文照常恢复', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    // 只有第 0 个候选的执行器在改动目标后抛错；第 1 个候选正常失败。
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs > 1) return;
      await writeFile(file, EXTERNAL, 'utf8');
      throw new Error('runner exploded');
    };
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.match(
      result.error ?? '',
      /^全部候选均未通过真实测试，工作区已恢复原状：#0 未运行：runner exploded；#1 失败（exit=1，truncated=false）\n注意：验证期间目标被改动，恢复前的内容已留档到 \.attestkern\/patch-candidates\/calc\.ts\.0\.[0-9a-f]{12}\.bak$/,
    );
    assert.equal(await readFile(file, 'utf8'), BROKEN, '执行器抛错也必须恢复原文');
    const archives = await listArchives(dir);
    assert.equal(archives.length, 1);
    assert.equal(await readFile(join(ARCHIVE_ROOT(dir), String(archives[0])), 'utf8'), EXTERNAL);
  });
});

test('㉕ 候选窗口内留过档、随后写回被放弃 ⇒ 失败结果同样带上留档路径', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 0 }, { exitCode: 1 }]);
    // 第 0 个候选的窗口内发生一次外部写入（留档）；写回加锁前又发生一次（写回被放弃）。
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs === 1) await writeFile(file, EXTERNAL, 'utf8');
    };
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const result = await withLockSeam(
      dir,
      async (attempt) => {
        if (attempt === 2) await writeFile(file, EXTERNAL, 'utf8');
      },
      () => tool.handle(callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]), ctxOf(dir)),
    );
    assert.match(
      result.error ?? '',
      /^写回候选失败: 目标 calc\.ts 在候选验证期间被其他会话修改，已放弃写回\n注意：验证期间目标被改动，恢复前的内容已留档到 \.attestkern\/patch-candidates\/calc\.ts\.0\.[0-9a-f]{12}\.bak$/,
    );
    assert.equal(await readFile(file, 'utf8'), EXTERNAL, '写回被放弃，外部改动保留');
    assert.equal((await listArchives(dir)).length, 1, '窗口内的那次改动仍留档');
  });
});

test('㉖ 已有文件在验证期间被删除 ⇒ 没有内容可留档但记一条告警；原文被恢复，结果不报留档', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    // 只有第 0 个候选的窗口内发生删除。
    let runs = 0;
    runner.duringRun = async () => {
      runs += 1;
      if (runs === 1) await rm(file, { force: true });
    };
    const warnings = captureWarnings();
    try {
      const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
        callOf('c', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
        ctxOf(dir),
      );
      assert.equal(await readFile(file, 'utf8'), BROKEN, '删除同样被恢复');
      assert.deepEqual(warnings.events, ['tool.patch_candidates.restore.deleted'], '「复活」不静默');
      assert.deepEqual(await listArchives(dir), []);
      assert.equal(result.error?.includes('留档'), false, '没有内容可留档，就不谎报留档路径');
    } finally {
      warnings.restore();
    }
  });
});

// ---------------------------------------------------------------------------
// CR4：试跑崩溃恢复日志（R3-U4）与恢复失败如实报告（R4/p18-4）
// ---------------------------------------------------------------------------

test('CR4/R3-U4：写候选前先落恢复日志——执行器运行期间原内容已可找回，正常收尾后删除', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    let journalsDuringRun = 0;
    let originalDuringRun: unknown;
    runner.duringRun = async () => {
      const journals = await listJournals(dir);
      journalsDuringRun = journals.length;
      const first = journals[0];
      if (first !== undefined) {
        const document = JSON.parse(await readFile(join(JOURNAL_ROOT(dir), first), 'utf8')) as {
          readonly entries?: readonly { readonly target?: string; readonly original?: string }[];
        };
        originalDuringRun = document.entries?.[0]?.original;
      }
    };
    const tool = new PatchCandidatesTool(dir, { policy: policyOf(), runner });
    const result = await tool.handle(
      callOf('c1', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.ok(journalsDuringRun > 0, '试跑期间必须已有恢复日志（崩溃越界窗口为零）');
    assert.equal(originalDuringRun, BROKEN, '日志里的 original 必须是试跑前的原文');
    assert.equal(await readFile(file, 'utf8'), BROKEN, '试跑后必须恢复原文');
    assert.deepEqual(await listJournals(dir), [], '全部恢复成功 ⇒ 日志必须删除');
    assert.ok(result.error?.includes('工作区已恢复原状'), result.error);
  });
});

test('CR4/R3-U4：上次崩溃留下的日志在下次调用时自动还原（只还原仍是候选内容的目标）', async () => {
  await withTemp(async (dir, file) => {
    // 手工造崩溃现场：文件停在候选内容，恢复日志还在（进程在「已写候选、未恢复」之间被杀）。
    await writeFile(file, `${PLUS_LINE}\n`, 'utf8');
    await mkdir(JOURNAL_ROOT(dir), { recursive: true });
    await writeFile(
      join(JOURNAL_ROOT(dir), 'crash.json'),
      JSON.stringify({
        version: 1,
        entries: [{ target: 'calc.ts', original: BROKEN, patched: `${PLUS_LINE}\n` }],
      }),
      'utf8',
    );
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c1', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.ok(
      result.error?.includes('已从上次试跑崩溃留下的恢复日志还原 1 个文件'),
      result.error,
    );
    assert.equal(await readFile(file, 'utf8'), BROKEN, '崩溃现场必须被自动还原');
    assert.deepEqual(await listJournals(dir), [], '消费过的日志必须删除');
  });
});

test('CR4/p18-4：恢复失败不得宣称「已恢复原状」——如实列出未恢复目标并保留日志', async () => {
  await withTemp(async (dir, file) => {
    const runner = new FakeRunner(file, [{ exitCode: 1 }, { exitCode: 1 }]);
    // 运行期把目标换成目录：恢复的原子写必然失败（磁盘满/AV 占用/租约被接管的可观测等价物）。
    runner.duringRun = async () => {
      await rm(file, { force: true });
      await mkdir(file, { recursive: true });
    };
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('c1', [patchOf(PLUS_LINE), patchOf(SWAPPED_LINE)]),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.ok(result.error?.includes('未能恢复'), result.error);
    assert.equal(result.error?.includes('工作区已恢复原状'), false, '恢复失败时不得宣称已恢复');
    assert.ok(result.error?.includes('calc.ts'), result.error);
    assert.ok((await listJournals(dir)).length > 0, '恢复未完成 ⇒ 日志必须保留待下次接管');
  });
});
