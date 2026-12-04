/**
 * patch_candidates 工具契约判据（真文件、真租约、真落盘；测试执行器与决策引擎用假件）。
 *
 * 钉住的行为：候选形状与大小上限、写盘前淘汰的逐候选如实列出、没有测试命令时的明确指引、
 * 「临时写入 → 跑测试 → 恢复原文」全程持锁、只有通过者才写回（`.bak` + 账本基线）、
 * 全部失败一个字节不落盘、平局裁决（体量 > noul > 序号，决策引擎 fail-open）、超时口径，
 * 以及两类并发保护：候选计算后 / 验证期间目标被外部改动时，**既不写候选、也不得拿旧原文
 * 覆盖别人的改动**。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PatchCandidatesTool } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import {
  WorkspaceFileCoordinator,
  type FileWriteLease,
} from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type {
  DecisionEngine,
  DecisionRequest,
  DecisionResponse,
} from '../../src/contracts/ports/decision/decisionEngine.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../src/contracts/ports/runtime/testRunOutcome.ts';
import type { ToolCall, ToolContext } from '../../src/contracts/ports/tool/tool.ts';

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
  const dir = await mkdtemp(join(tmpdir(), 'omni-pc-'));
  try {
    await writeFile(join(dir, 'calc.ts'), BROKEN, 'utf8');
    return await fn(dir, join(dir, 'calc.ts'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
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
