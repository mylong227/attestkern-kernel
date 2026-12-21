/**
 * `patch_candidates` 隔离试跑判据（R3-U4 剩余项）。
 *
 * 生产组合根以 `staging:true` 构造工具：候选写入临时拷贝，测试命令在拷贝里跑；
 * 真实工作区在试验期间保持原文，只有胜出候选最终写回。这里用真临时目录 + 假执行器
 * 钉住「真实文件不被试跑改动 / 执行器看到候选内容 / 临时树收尾删除」三条。
 */
import assert from 'node:assert/strict';
import { existsSync, lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PatchCandidatesTool } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import { StagedCandidateRunner } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool/stagedCandidateRunner.ts';
import { StagingWorkspace } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool/stagingWorkspace.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type { TestCommandRunner } from '../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../src/contracts/ports/runtime/testRunOutcome.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const BROKEN = 'export const add = (a: number, b: number): number => a - b;\n';
const PLUS = 'export const add = (a: number, b: number): number => a + b;\n';
const SWAPPED = 'export const add = (a: number, b: number): number => b + a;\n';

/**
 * 造一条单行替换补丁。
 *
 * @param line 新行。
 * @returns unified diff。
 */
const patchOf = (line: string): string =>
  ['--- a/calc.ts', '+++ b/calc.ts', '@@ -1,1 +1,1 @@', `-${BROKEN.trim()}`, `+${line.trim()}`, ''].join('\n');

/**
 * @param root 工作区根。
 * @returns 工具上下文。
 */
const ctxOf = (root: string): ToolContext => ({ sessionId: 'staging', workspaceRoot: root });

/**
 * @param id 调用 id。
 * @param candidates 候选。
 * @returns 工具调用。
 */
const callOf = (id: string, candidates: readonly string[]): ToolCall => ({
  id,
  name: 'patch_candidates',
  arguments: { candidates },
});

/** 记录隔离 cwd / 候选内容 / 真实文件在测试窗口内的内容。 */
class StagingRunner implements TestCommandRunner {
  /** 每次执行的 cwd。 */
  public readonly cwds: string[] = [];
  /** 每次执行时隔离树里的 calc.ts 内容。 */
  public readonly staged: (string | undefined)[] = [];
  /** 每次执行时真实工作区里的 calc.ts 内容。 */
  public readonly real: (string | undefined)[] = [];
  /** 按序返回的退出码。 */
  private cursor = 0;

  /**
   * @param realFile 真实工作区目标文件。
   * @param exits 按序退出码。
   */
  public constructor(
    private readonly realFile: string,
    private readonly exits: readonly number[],
  ) {}

  /**
   * @param _command 命令。
   * @param cwd 隔离工作区。
   * @returns 脚本化结果。
   */
  public async run(
    _command: string,
    cwd: string,
    _timeoutMs: number,
    _maxOutputBytes: number,
    _sessionId: string,
    _signal?: AbortSignal,
  ): Promise<TestRunOutcome> {
    this.cwds.push(cwd);
    this.staged.push(await readFile(join(cwd, 'calc.ts'), 'utf8').catch(() => undefined));
    this.real.push(await readFile(this.realFile, 'utf8').catch(() => undefined));
    const exitCode = this.exits[this.cursor] ?? 1;
    this.cursor += 1;
    return { exitCode, output: '', timedOut: false };
  }
}

test('staging：候选只写临时拷贝，测试窗口内真实文件保持原文；胜出后再写回', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    const realFile = join(root, 'calc.ts');
    await writeFile(realFile, BROKEN, 'utf8');
    const runner = new StagingRunner(realFile, [0, 1]);
    const result = await new PatchCandidatesTool(root, {
      staging: true,
      policy: SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 }),
      runner,
    }).handle(callOf('c', [patchOf(PLUS), patchOf(SWAPPED)]), ctxOf(root));

    assert.equal(result.ok, true);
    assert.deepEqual(runner.staged, [PLUS, SWAPPED], '执行器在隔离树里看到对应候选');
    assert.deepEqual(runner.real, [BROKEN, BROKEN], '试验期间真实工作区不得被候选改写');
    assert.equal(await readFile(realFile, 'utf8'), PLUS, '胜出候选最终写回真实工作区');
    for (const cwd of runner.cwds) assert.equal(existsSync(cwd), false, '隔离树必须收尾删除');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('staging：全部候选失败 ⇒ 真实工作区保持原文，且不需要恢复日志', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    const realFile = join(root, 'calc.ts');
    await writeFile(realFile, BROKEN, 'utf8');
    const runner = new StagingRunner(realFile, [1, 1]);
    const result = await new PatchCandidatesTool(root, {
      staging: true,
      policy: SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 }),
      runner,
    }).handle(callOf('c', [patchOf(PLUS), patchOf(SWAPPED)]), ctxOf(root));

    assert.equal(result.ok, false);
    assert.deepEqual(runner.real, [BROKEN, BROKEN]);
    assert.equal(await readFile(realFile, 'utf8'), BROKEN);
    assert.equal(existsSync(join(root, '.attestkern', 'patch-candidates-journal')), false);
    for (const cwd of runner.cwds) assert.equal(existsSync(cwd), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('staged runner：候选计算后目标被外部改动 ⇒ 不建隔离树、不跑测试', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    const realFile = join(root, 'calc.ts');
    await writeFile(realFile, BROKEN, 'utf8');
    const runner = new StagingRunner(realFile, [0]);
    const outcome = await StagedCandidateRunner.run({
      root,
      candidate: {
        index: 0,
        patch: '',
        outputs: new Map([['calc.ts', PLUS]]),
        originals: new Map([['calc.ts', SWAPPED]]),
        size: 1,
      },
      command: SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 }),
      timeoutMs: 5_000,
      deadline: Date.now() + 5_000,
      context: ctxOf(root),
      runner,
    });
    assert.match(outcome.note, /候选计算后被修改/u);
    assert.equal(runner.cwds.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('staged runner：测试超时 / 执行器抛错都收敛为未通过，真实文件不变', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    const realFile = join(root, 'calc.ts');
    await writeFile(realFile, BROKEN, 'utf8');
    const candidate = {
      index: 0,
      patch: '',
      outputs: new Map([['calc.ts', PLUS]]),
      originals: new Map([['calc.ts', BROKEN]]),
      size: 1,
    };
    const common = {
      root,
      candidate,
      command: SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 }),
      timeoutMs: 5_000,
      deadline: Date.now() + 5_000,
      context: ctxOf(root),
    };
    const timedOut = await StagedCandidateRunner.run({
      ...common,
      runner: { run: async () => ({ exitCode: null, output: '', timedOut: true }) },
    });
    assert.match(timedOut.note, /超时/u);
    const thrown = await StagedCandidateRunner.run({
      ...common,
      runner: { run: async () => { throw new Error('runner boom'); } },
    });
    assert.match(thrown.note, /隔离试验工作区或测试执行器失败/u);
    assert.equal(await readFile(realFile, 'utf8'), BROKEN);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('StagingWorkspace：源目录缺失时保留原始错误，不返回可用的候选树', async () => {
  const root = await mkdtemp(join(tmpdir(), 'staging-source-'));
  try {
    await assert.rejects(StagingWorkspace.create(join(root, 'missing')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('StagingWorkspace：node_modules 以链接挂到隔离树，cleanup 删除隔离根', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    await mkdir(join(root, 'node_modules'), { recursive: true });
    const arena = await StagingWorkspace.create(root);
    assert.equal(existsSync(join(arena.path, 'node_modules')), true);
    const path = arena.path;
    await arena.cleanup();
    assert.equal(existsSync(path), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('staging：带 UTF-8 BOM 的目标不因 BOM 差异被误判为「计算后被修改」', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    const realFile = join(root, 'calc.ts');
    await writeFile(realFile, `\uFEFF${BROKEN}`, 'utf8');
    const runner = new StagingRunner(realFile, [0]);
    const result = await new PatchCandidatesTool(root, {
      staging: true,
      policy: SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 }),
      runner,
    }).handle(callOf('bom', [patchOf(PLUS), patchOf(SWAPPED)]), ctxOf(root));

    assert.equal(result.ok, true, String(result.error ?? ''));
    assert.equal(runner.cwds.length, 2, '带 BOM 的目标必须能进入隔离试跑');
    const written = await readFile(realFile, 'utf8');
    assert.equal(written.startsWith('\uFEFF'), true, '写回必须保留原文件的 BOM 形态');
    assert.equal(written.slice(1), PLUS);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('StagingWorkspace：dist 复制而非链接，构建写入不会穿透到真实工作区', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-pc-stage-'));
  try {
    await mkdir(join(root, 'dist'), { recursive: true });
    await writeFile(join(root, 'dist', 'marker.txt'), 'original', 'utf8');
    const arena = await StagingWorkspace.create(root);
    try {
      const stagedDist = join(arena.path, 'dist');
      assert.equal(lstatSync(stagedDist).isSymbolicLink(), false, 'dist 必须是真实目录，不能是链接');
      await writeFile(join(stagedDist, 'marker.txt'), 'built', 'utf8');
      assert.equal(await readFile(join(root, 'dist', 'marker.txt'), 'utf8'), 'original');
    } finally {
      await arena.cleanup();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
