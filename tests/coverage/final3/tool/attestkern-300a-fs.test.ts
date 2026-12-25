/**
 * cov-300a：tool/fs 子域残余分支收口（真文件、真租约、真账本）。
 *
 * 只补 `cov-rows10.csv` 里仍然裸露的判定点：
 * - `edit` / `apply_patch` 的 1500 行三方合并超限（`too-large` 保守拒绝）；
 * - `apply_patch` 多目标「部分有基线、部分没有」的混合合并；
 * - `patch_applier` 的 hunk 体内空上下文行；
 * - `patch_candidates` 未配执行器 / 超时与通过并存 / LaYa noul 缺失时的平局裁决；
 * - `write_file` 的「基线全文被容量丢弃」「文件被外部删除」「等锁期间被创建或删除」；
 * - `grep` / `glob` 缺 pattern 的入口守卫；`path_suggestion` 的空根；`file_content_ledger`
 *   的未知路径与 owner 淘汰；`workspace_file_path.displayOf` 的同根返回。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EditFileTool } from '../../../../src/kernel/adapters/tool/fs/editFileTool.ts';
import { ApplyPatchTool } from '../../../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { PatchApplier } from '../../../../src/kernel/adapters/tool/fs/patchApplier.ts';
import { PatchCandidatesTool } from '../../../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import { WriteFileTool } from '../../../../src/kernel/adapters/tool/fs/writeFileTool.ts';
import { GrepTool } from '../../../../src/kernel/adapters/tool/fs/grepTool.ts';
import { GlobTool } from '../../../../src/kernel/adapters/tool/fs/globTool.ts';
import { PathSuggestion } from '../../../../src/kernel/adapters/tool/fs/pathSuggestion.ts';
import { FileContentLedger } from '../../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { WorkspaceFilePath } from '../../../../src/kernel/adapters/tool/fs/workspaceFilePath.ts';
import { WorkspaceFileCoordinator } from '../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type { DecisionEngine } from '../../../../src/contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionRequest } from '../../../../src/contracts/ports/decision/decisionEngine/decisionRequest.ts';
import type { DecisionResponse } from '../../../../src/contracts/ports/decision/decisionEngine/decisionResponse.ts';
import type { TestCommandRunner } from '../../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../src/contracts/ports/runtime/testRunOutcome.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: 'x', arguments: args });

/** 在临时工作区内执行，收尾清掉协调器缓存与目录。 */
const withTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-300a-fs-'));
  try {
    return await fn(dir);
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

/** 1501 行的正文（三个版本互不相同 ⇒ 三方合并的差分矩阵必超 2e6 单元）。 */
const BIG_LINES = Array.from({ length: 1_500 }, (_, index) => `line-${String(index)}`).join('\n');

const bigText = (): string => `${BIG_LINES}\n`;

/** 把 big 的第 0 行改成外部版本（theirs 与 base 不同）。 */
const externallyChanged = (): string => `${BIG_LINES.replace('line-0', 'line-0 external')}\n`;

/** 在仍持锁、执行任务前介入（模拟等锁期间的并发改动）。 */
type WithWrite = <T>(
  absolutePath: string,
  task: (lease: unknown) => Promise<T>,
  options: { readonly signal?: AbortSignal | undefined },
) => Promise<T>;

const withIntervention = async <T>(
  root: string,
  intervene: () => Promise<void>,
  fn: () => Promise<T>,
): Promise<T> => {
  const coordinator = WorkspaceFileCoordinator.of(root);
  const slot = coordinator as unknown as { withWrite?: WithWrite };
  const real = (slot.withWrite ?? coordinator.withWrite).bind(coordinator) as WithWrite;
  slot.withWrite = (absolutePath, task, options) =>
    real(
      absolutePath,
      async (lease) => {
        await intervene();
        return task(lease);
      },
      options,
    );
  try {
    return await fn();
  } finally {
    delete slot.withWrite;
  }
};

test('edit：参数缺省不炸（?? 兜底走空串后被路径守卫拒绝）', async () => {
  await withTemp(async (dir) => {
    const result = await new EditFileTool(dir).handle(callOf('e0', {}), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.notEqual(String(result.error), '');
  });
});

test('edit：1500 行三方合并超限 ⇒ 保守拒绝并提示基线已过期', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'big.txt');
    const base = bigText();
    await writeFile(file, externallyChanged(), 'utf8');
    const ledger = new FileContentLedger();
    ledger.observe(file, base, 's1');
    const result = await new EditFileTool(dir, ledger).handle(
      callOf('e1', { path: 'big.txt', old_string: 'line-100\n', new_string: 'line-100 edited\n' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.match(String(result.error), /基线/u);
    assert.equal(await readFile(file, 'utf8'), externallyChanged());
  });
});

test('apply_patch：1500 行三方合并超限 ⇒ 退回「在磁盘现状上重放」并写入', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'big.txt');
    await writeFile(file, externallyChanged(), 'utf8');
    const ledger = new FileContentLedger();
    ledger.observe(file, bigText(), 's1');
    const patch = [
      '--- a/big.txt',
      '+++ b/big.txt',
      '@@ -101,1 +101,1 @@',
      '-line-100',
      '+line-100 patched',
      '',
    ].join('\n');
    const result = await new ApplyPatchTool(dir, ledger).handle(callOf('p1', { patch }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.match(await readFile(file, 'utf8'), /line-100 patched/u);
  });
});

test('apply_patch：多目标里部分有会话基线 ⇒ 无基线目标按磁盘现状参与合并', async () => {
  await withTemp(async (dir) => {
    const a = join(dir, 'a.ts');
    const b = join(dir, 'b.ts');
    await writeFile(a, 'alpha\n', 'utf8');
    await writeFile(b, 'beta\n', 'utf8');
    const ledger = new FileContentLedger();
    ledger.observe(a, 'alpha\n', 's1');
    const patch = [
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,1 +1,1 @@',
      '-alpha',
      '+ALPHA',
      '--- a/b.ts',
      '+++ b/b.ts',
      '@@ -1,1 +1,1 @@',
      '-beta',
      '+BETA',
      '',
    ].join('\n');
    const result = await new ApplyPatchTool(dir, ledger).handle(callOf('p2', { patch }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(await readFile(a, 'utf8'), 'ALPHA\n');
    assert.equal(await readFile(b, 'utf8'), 'BETA\n');
  });
});

test('patch_applier：hunk 体内的空行按空上下文行匹配（容忍剥行尾空格的 diff）', () => {
  const patch = [
    '--- a/f.txt',
    '+++ b/f.txt',
    '@@ -1,3 +1,3 @@',
    ' one',
    '',
    '-three',
    '+THREE',
    '',
  ].join('\n');
  const applied = new PatchApplier().apply('one\n\nthree\n', patch);
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.newContent, 'one\n\nTHREE\n');
});

/** 按脚本返回测试结果（每个候选一次执行）。 */
class ScriptedRunner implements TestCommandRunner {
  public calls = 0;

  public constructor(private readonly outcomes: readonly TestRunOutcome[]) {}

  public async run(): Promise<TestRunOutcome> {
    const outcome = this.outcomes[this.calls] ?? { exitCode: 1, output: '', timedOut: false };
    this.calls += 1;
    return outcome;
  }
}

/** 前两个候选平局时给不同 noul（第二个缺失），用于覆盖裁决器的 undefined 比较。 */
class PartialNoulEngine implements DecisionEngine {
  public readonly name = 'partial-noul';
  private cursor = 0;
  private static readonly NOULS: readonly (number | undefined)[] = [5, undefined, 9];

  public isAvailable(): boolean {
    return true;
  }

  public async decide(_request: DecisionRequest): Promise<DecisionResponse> {
    const noul = PartialNoulEngine.NOULS[this.cursor];
    this.cursor += 1;
    return noul === undefined
      ? { available: true, answers: {} }
      : { available: true, answers: { passTest: { noul } } };
  }
}

const policyOf = (): SelfVerifyPolicy =>
  SelfVerifyPolicy.from({ command: 'npm test', timeoutMs: 5_000, maxOutputBytes: 4_096 });

const BASE_LINE = 'export const add = (a: number, b: number): number => a - b;';

const patchOf = (newLine: string): string =>
  [
    '--- a/calc.ts',
    '+++ b/calc.ts',
    '@@ -1,1 +1,1 @@',
    `-${BASE_LINE}`,
    `+${newLine}`,
    '',
  ].join('\n');

test('patch_candidates：未配置受控验证执行器 ⇒ 逐候选标注未运行', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'calc.ts'), `${BASE_LINE}\n`, 'utf8');
    const result = await new PatchCandidatesTool(dir, { policy: policyOf() }).handle(
      callOf('pc0', { candidates: [patchOf('AAAA'), patchOf('BBBB')] }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.match(String(result.error), /未配置受控验证执行器/u);
  });
});

test('patch_candidates：超时失败与通过并存 ⇒ 成功摘要同时带 timeout 与 exit', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'calc.ts');
    await writeFile(file, `${BASE_LINE}\n`, 'utf8');
    const runner = new ScriptedRunner([
      { exitCode: null, output: '', timedOut: true },
      { exitCode: 0, output: '', timedOut: false },
    ]);
    const result = await new PatchCandidatesTool(dir, { policy: policyOf(), runner }).handle(
      callOf('pc1', { candidates: [patchOf('A'.repeat(BASE_LINE.length)), patchOf('B'.repeat(BASE_LINE.length))] }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true);
    assert.match(String(result.output), /timeout/u);
    assert.match(String(result.output), /exit=0/u);
  });
});

test('patch_candidates：平局里 noul 缺失 ⇒ 裁决器按 undefined 规则排序且不崩', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'calc.ts');
    await writeFile(file, `${BASE_LINE}\n`, 'utf8');
    const line = (letter: string): string => letter.repeat(BASE_LINE.length);
    const runner = new ScriptedRunner([
      { exitCode: 0, output: '', timedOut: false },
      { exitCode: 0, output: '', timedOut: false },
      { exitCode: 0, output: '', timedOut: false },
    ]);
    const tool = new PatchCandidatesTool(dir, {
      policy: policyOf(),
      runner,
      decisionEngine: new PartialNoulEngine(),
    });
    const result = await tool.handle(
      callOf('pc2', { candidates: [patchOf(line('A')), patchOf(line('B')), patchOf(line('C'))] }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true);
    assert.equal(runner.calls, 3);
  });
});

test('write_file：基线全文被容量丢弃（只剩指纹）⇒ 内容一致时放行写入', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const big = 'x'.repeat(600 * 1024);
    await writeFile(file, big, 'utf8');
    const ledger = new FileContentLedger();
    ledger.remember(file, big, 's1');
    assert.equal(ledger.baselineTextOf(file, 's1'), undefined);
    const result = await new WriteFileTool(dir, ledger).handle(
      callOf('w1', { path: 'a.txt', content: 'small' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true);
    assert.equal(await readFile(file, 'utf8'), 'small');
  });
});

test('write_file：有基线但文件被外部删除 ⇒ 冲突文案指明「已被外部删除」', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'gone.txt');
    await writeFile(file, 'alpha', 'utf8');
    const ledger = new FileContentLedger();
    ledger.observe(file, 'alpha', 's1');
    await unlink(file);
    const result = await new WriteFileTool(dir, ledger).handle(
      callOf('w2', { path: 'gone.txt', content: 'beta' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.match(String(result.error), /已被外部删除/u);
  });
});

test('write_file：只剩指纹基线且磁盘已变化 ⇒ 冲突文案指明「磁盘内容已变化」', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'changed.txt');
    const big = 'x'.repeat(600 * 1024);
    await writeFile(file, big, 'utf8');
    const ledger = new FileContentLedger();
    // 超过单条基线上限 ⇒ 只留指纹、不留全文（三方合并不可用）。
    ledger.remember(file, big, 's1');
    await writeFile(file, `${big}y`, 'utf8');
    const result = await new WriteFileTool(dir, ledger).handle(
      callOf('w5', { path: 'changed.txt', content: 'beta' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.match(String(result.error), /磁盘内容已变化/u);
  });
});

test('write_file：等锁期间文件被创建（intent=undefined）⇒ 拒绝覆盖', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'late.txt');
    const tool = new WriteFileTool(dir, new FileContentLedger());
    await withIntervention(
      dir,
      () => writeFile(file, 'alpha', 'utf8'),
      async () => {
        const result = await tool.handle(callOf('w3', { path: 'late.txt', content: 'beta' }), ctxOf(dir));
        assert.equal(result.ok, false);
        assert.match(String(result.error), /拿到写锁前/u);
      },
    );
  });
});

test('write_file：等锁期间文件被删除（current=undefined）⇒ 拒绝并按空串摘要', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'doomed.txt');
    await writeFile(file, 'alpha', 'utf8');
    const tool = new WriteFileTool(dir, new FileContentLedger());
    await withIntervention(
      dir,
      () => unlink(file),
      async () => {
        const result = await tool.handle(callOf('w4', { path: 'doomed.txt', content: 'beta' }), ctxOf(dir));
        assert.equal(result.ok, false);
        assert.match(String(result.error), /拿到写锁前/u);
      },
    );
  });
});

test('grep / glob：缺 pattern 时入口守卫给出可读错误', async () => {
  await withTemp(async (dir) => {
    await mkdir(join(dir, 'sub'));
    const grep = await new GrepTool(dir).handle(callOf('g0', {}), ctxOf(dir));
    const glob = await new GlobTool(dir).handle(callOf('g1', {}), ctxOf(dir));
    assert.deepEqual(grep, { callId: 'g0', ok: false, error: 'pattern 不能为空' });
    assert.deepEqual(glob, { callId: 'g1', ok: false, error: 'pattern 不能为空' });
  });
});

test('path_suggestion：空根按当前目录遍历（不因 root="" 崩溃）', async () => {
  const previous = process.cwd();
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'needle.ts'), 'x', 'utf8');
    process.chdir(dir);
    try {
      const suggestions = new PathSuggestion().suggest('', 'niddle.ts', 'file');
      assert.ok(Array.isArray(suggestions));
      assert.ok(suggestions.includes('needle.ts'), suggestions.join(','));
    } finally {
      process.chdir(previous);
    }
  });
});

test('file_content_ledger：未知路径 owner 数为 0；超出会话上限淘汰最旧会话', () => {
  const ledger = new FileContentLedger();
  assert.equal(ledger.ownerCountOf('/not/tracked.ts'), 0);
  const path = '/tmp/attestkern-300a-owner.ts';
  ledger.remember(path, 'v0', 'owner-first');
  for (let index = 1; index <= 128; index += 1) {
    ledger.remember(path, `v${String(index)}`, `o${String(index)}`);
  }
  // 会话上限 128：第 129 个 owner 触发淘汰，最终仍为 128 个。
  assert.equal(ledger.ownerCountOf(path), 128);
});

test('workspace_file_path：displayOf(同根) 退回绝对路径；排序按 key 去重', () => {
  const root = join(tmpdir(), 'attestkern-300a-root');
  assert.equal(WorkspaceFilePath.displayOf(root, root), root);
  assert.deepEqual(WorkspaceFilePath.uniqueSorted([root, root]), [root]);
});
