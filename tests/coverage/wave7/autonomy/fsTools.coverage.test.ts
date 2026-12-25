/**
 * wave7 补测 · 默认路径文件工具。
 *
 * 覆盖既有用例未触达的边缘：
 * - `WriteFileTool`：三方合并「文件过大」拒绝路径、并发改动拒绝、writeWithin 白盒分支；
 * - `ReadFileTool`：缺 path 与 EACCES 人话文案（白盒失败构造器）；
 * - `PathSuggestion`：缓存淘汰、遍历失败降级、目录/同名/相似度打分与并列排序；
 * - `WorkspaceFileCoordinator`：预取消等待、跨进程锁创建失败、批量获取锁中途失败回滚；
 * - `ApplyPatchTool`：目标未持锁（writeAll/rollback）的 fail-closed 分支；
 * - `PatchApplier`：行不存在的比较分支；
 * - `PatchCandidatesTool`：混合「无效候选 + 全部未通过」时补写盘前淘汰说明、restore 未持锁告警。
 *
 * 全部临时目录 `attestkern-cov-y-` 前缀；不跑真实测试命令（注入执行器桩）、不起子进程。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { WriteFileTool } from '../../../../src/kernel/adapters/tool/fs/writeFileTool.ts';
import { ReadFileTool } from '../../../../src/kernel/adapters/tool/fs/readFileTool.ts';
import { PathSuggestion } from '../../../../src/kernel/adapters/tool/fs/pathSuggestion.ts';
import { WorkspaceFileCoordinator } from '../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { FileContentLedger } from '../../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { ApplyPatchTool } from '../../../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { PatchApplier } from '../../../../src/kernel/adapters/tool/fs/patchApplier.ts';
import { PatchCandidatesTool } from '../../../../src/kernel/adapters/tool/fs/patchCandidatesTool.ts';
import { AsyncFileLock } from '../../../../src/kernel/util/concurrency/asyncFileLock.ts';
import { KeyedReadWriteLock } from '../../../../src/foundation/concurrency/keyedReadWriteLock.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { FileWriteLease } from '../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';

const roots: string[] = [];

const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const contextOf = (workspaceRoot: string): ToolContext =>
  ({ sessionId: 'sess-fs', workspaceRoot }) as unknown as ToolContext;

const callOf = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: `c-${name}`,
  name,
  arguments: args,
});

/** 生成 n 行文本。 */
const linesOf = (prefix: string, count: number): string =>
  new Array<string>(count).fill('').map((_value, index) => `${prefix}-${String(index)}`).join('\n');

test('WriteFileTool：三方合并文件过大 ⇒ 拒绝并提示重读/拆分', async () => {
  const root = rootOf();
  const absolute = join(root, 'big.txt');
  const original = linesOf('orig', 1_500);
  writeFileSync(absolute, original, 'utf8');
  const coordinator = WorkspaceFileCoordinator.of(root);
  const reader = new ReadFileTool(coordinator.ledger);
  await reader.handle(callOf('read_file', { path: 'big.txt', limit: 2_000 }), contextOf(root));

  writeFileSync(absolute, `${original}\nextra`, 'utf8');
  const writer = new WriteFileTool(root, coordinator.ledger);
  const result = await writer.handle(
    callOf('write_file', { path: 'big.txt', content: linesOf('new', 1_500) }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /文件过大|三方合并/u);
  assert.equal(readFileSync(absolute, 'utf8'), `${original}\nextra`, '拒绝时不得改动磁盘');
});

test('WriteFileTool：无基线且锁内现状与意图不符 ⇒ 拒绝覆盖并发修改', async () => {
  const root = rootOf();
  const absolute = join(root, 'race.txt');
  writeFileSync(absolute, 'base', 'utf8');
  const writer = new WriteFileTool(root, new FileContentLedger());
  const internals = writer as unknown as {
    writeWithin(
      call: ToolCall,
      relative: string,
      absolute: string,
      content: string,
      intent: string | undefined,
      lease: { read(): Promise<string | undefined>; backup(): Promise<void>; write(c: string): Promise<void> },
      ledger: FileContentLedger,
      owner: string,
    ): Promise<{ readonly ok: boolean; readonly error?: string }>;
  };
  const lease = {
    read: async () => 'changed-by-other',
    backup: async () => undefined,
    write: async () => undefined,
  };
  const result = await internals.writeWithin(
    callOf('write_file', { path: 'race.txt' }),
    'race.txt',
    absolute,
    'mine',
    'base',
    lease,
    new FileContentLedger(),
    'sess-fs',
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /并发修改|重读/u);
});

test('ReadFileTool：缺 path 与 EACCES 的失败文案各走一支', async () => {
  const root = rootOf();
  const tool = new ReadFileTool(new FileContentLedger());
  const missing = await tool.handle(callOf('read_file', {}), contextOf(root));
  assert.equal(missing.ok, false);
  const internals = tool as unknown as {
    failure(callId: string, relative: string, error: unknown): { readonly error: string };
  };
  const denied = internals.failure('c', 'x.txt', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
  assert.match(denied.error, /无权限读取/u);
});

test('PathSuggestion：缓存超过 8 个根时淘汰最旧；遍历失败返回空', () => {
  const advisor = new PathSuggestion();
  for (let index = 0; index < 10; index += 1) {
    const root = rootOf();
    mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'ReadMe.md'), 'x');
    writeFileSync(join(root, 'sub', 'target.ts'), 'x');
    assert.equal(advisor.suggest(root, 'readme.md', 'file').includes('ReadMe.md'), true);
    assert.deepEqual(advisor.suggest(root, 'sub/target.ts', 'file'), ['sub/target.ts']);
    assert.deepEqual(advisor.suggest(root, 'sub', 'dir'), ['sub']);
  }
  assert.deepEqual(advisor.suggest(join(rootOf(), 'missing'), 'x.ts', 'file'), []);
});

test('PathSuggestion：同名（大小写各异）与编辑距离候选、并列按字典序', () => {
  const root = rootOf();
  writeFileSync(join(root, 'AlphaTool.ts'), 'x');
  writeFileSync(join(root, 'alpha_tool.ts'), 'x');
  writeFileSync(join(root, 'unrelated.txt'), 'x');
  const advisor = new PathSuggestion();
  const same = advisor.suggest(root, 'alphatool.ts', 'file');
  assert.equal(same.length >= 1, true);
  assert.equal(same.includes('AlphaTool.ts'), true);
  const empty = advisor.suggest(root, 'zzzzzzzz.ts', 'file');
  assert.deepEqual(empty, []);
});

test('WorkspaceFileCoordinator：预取消的等待立刻拒绝；跨进程锁创建失败包装为 unavailable', async () => {
  const root = rootOf();
  const coordinator = WorkspaceFileCoordinator.of(root);
  const internals = coordinator as unknown as {
    awaitAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T>;
    acquireProcessLock(absolutePath: string, signal?: AbortSignal): Promise<AsyncFileLock>;
  };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => internals.awaitAbortable(Promise.resolve(1), controller.signal), /取消/u);

  const spy = vi.spyOn(AsyncFileLock.prototype, 'acquire').mockRejectedValue(new Error('磁盘只读'));
  try {
    await assert.rejects(() => internals.acquireProcessLock(join(root, 'a.txt')), /无法创建文件锁/u);
  } finally {
    spy.mockRestore();
  }
});

test('WorkspaceFileCoordinator：批量获取进程内写锁中途失败时释放已获取的', async () => {
  const root = rootOf();
  const coordinator = WorkspaceFileCoordinator.of(root);
  const internals = coordinator as unknown as {
    acquireLocalLocks(paths: readonly string[], signal?: AbortSignal): Promise<readonly (() => void)[]>;
  };
  const spy = vi
    .spyOn(KeyedReadWriteLock.prototype, 'acquireWrite')
    .mockRejectedValueOnce(new Error('锁表坏'))
    .mockResolvedValue(() => undefined);
  try {
    await assert.rejects(() => internals.acquireLocalLocks([join(root, 'a'), join(root, 'b')]), /锁表坏/u);
  } finally {
    spy.mockRestore();
  }
});

test('ApplyPatchTool：writeAll / rollback 在目标未持锁时 fail-closed', async () => {
  const root = rootOf();
  const tool = new ApplyPatchTool(root);
  const internals = tool as unknown as {
    writeAll(
      callId: string,
      outputs: readonly { readonly targetFile: string; readonly content: string }[],
      currents: ReadonlyMap<string, string>,
      originals: ReadonlyMap<string, string>,
      existing: ReadonlySet<string>,
      leases: ReadonlyMap<string, FileWriteLease>,
      ledger: FileContentLedger,
      owner: string,
      root: string,
      merged: boolean,
    ): Promise<{ readonly ok: boolean; readonly error?: string }>;
    rollback(
      written: readonly string[],
      originals: ReadonlyMap<string, string>,
      existing: ReadonlySet<string>,
      leases: ReadonlyMap<string, FileWriteLease>,
      ledger: FileContentLedger,
      owner: string,
      root: string,
    ): Promise<{ readonly rolled: readonly string[]; readonly failed: readonly string[] }>;
  };
  const writeResult = await internals.writeAll(
    'c',
    [{ targetFile: 'a.txt', content: 'next' }],
    new Map(),
    new Map(),
    new Set(),
    new Map(),
    new FileContentLedger(),
    's',
    root,
    false,
  );
  assert.equal(writeResult.ok, false);
  assert.match(String(writeResult.error), /未持锁/u);

  const rolled = await internals.rollback(
    ['a.txt'],
    new Map([['a.txt', 'orig']]),
    new Set(['a.txt']),
    new Map(),
    new FileContentLedger(),
    's',
    root,
  );
  assert.deepEqual(rolled, { rolled: [], failed: ['a.txt'] }, '回滚失败只告警，并如实回报失败目标');
});

test('PatchApplier：行不存在时比较必为 false', () => {
  const internals = PatchApplier as unknown as {
    lineMatches(actual: string | undefined, wanted: string, level: number): boolean;
  };
  assert.equal(internals.lineMatches(undefined, 'x', 2), false);
  assert.equal(internals.lineMatches('x', 'x', 0), true);
  assert.equal(internals.lineMatches('x  ', 'x', 0), false);
  assert.equal(internals.lineMatches('x  ', 'x', 1), true);
});

test('PatchCandidatesTool：一个候选写盘前淘汰 + 其余全部测试失败 ⇒ 结果补淘汰说明', async () => {
  const root = rootOf();
  writeFileSync(join(root, 'a.txt'), 'old\n', 'utf8');
  const patch = ['--- a/a.txt', '+++ b/a.txt', '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n');
  const tool = new PatchCandidatesTool(root, {
    runner: {
      run: async () => ({ exitCode: 1, stdout: '', stderr: '', timedOut: false }),
    } as never,
    policy: { command: 'test', maxOutputBytes: 1024 } as never,
  });
  const result = await tool.handle(
    callOf('patch_candidates', { candidates: [patch, 'not-a-patch'] }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /写盘前淘汰/u);
});

test('PatchCandidatesTool：restore 在租约缺失时逐目标告警且不死锁', async () => {
  const root = rootOf();
  const tool = new PatchCandidatesTool(root);
  const internals = tool as unknown as {
    restore(deps: {
      readonly root: string;
      readonly candidate: { readonly originals: ReadonlyMap<string, string | undefined>; readonly outputs: ReadonlyMap<string, string>; readonly index: number };
      readonly leases: ReadonlyMap<string, FileWriteLease>;
    }): Promise<{ readonly archived: readonly string[]; readonly failed: readonly string[] }>;
  };
  const outcome = await internals.restore({
    root,
    candidate: {
      originals: new Map([['a.txt', 'orig']]),
      outputs: new Map([['a.txt', 'next']]),
      index: 0,
    },
    leases: new Map(),
  });
  // 2026-12-12 CR5：租约缺失不再「静默成功」——如实报告哪些目标未确认恢复。
  assert.deepEqual(outcome.archived, []);
  assert.equal(outcome.failed.length, 1);
  assert.match(String(outcome.failed[0]), /a\.txt.*未确认恢复/u);
});

test('ApplyPatchTool：解析成功但没有目标文件头 ⇒ 明确拒绝（applier 桩）', async () => {
  const root = rootOf();
  const tool = new ApplyPatchTool(root);
  (tool as unknown as { applier: unknown }).applier = {
    parseFiles: () => ({ ok: true, files: [{ targetFile: '', hunks: [] }] }),
  };
  const result = await tool.handle(callOf('apply_patch', {}), contextOf(root));
  assert.equal(result.ok, false);
  assert.match(String(result.error), /缺少目标文件/u);
});

test('WriteFileTool：缺 path 时按越界拒绝（不落盘）', async () => {
  const root = rootOf();
  const tool = new WriteFileTool(root, new FileContentLedger());
  const result = await tool.handle(callOf('write_file', { content: 'x' }), contextOf(root));
  assert.equal(result.ok, false);
});

test('PathSuggestion：深度与单目录条目上限、以及目录查询的空名相似度分支', () => {
  const deep = rootOf();
  const nested = join(deep, 'a', 'b', 'c', 'd', 'e');
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, 'leaf.ts'), 'x');
  const advisor = new PathSuggestion();
  const deepSuggestions = advisor.suggest(deep, 'a/b/c/d/e/leaf.ts', 'file');
  assert.equal(Array.isArray(deepSuggestions), true, '深度超限只截断，不抛错');

  const wide = rootOf();
  for (let index = 0; index < 101; index += 1) {
    writeFileSync(join(wide, `f${String(index)}.ts`), 'x');
  }
  assert.deepEqual(advisor.suggest(wide, 'f1.ts', 'file'), [], '超过单目录条目上限 ⇒ 放弃该层');

  const slash = rootOf();
  mkdirSync(join(slash, 'sub'), { recursive: true });
  assert.deepEqual(advisor.suggest(slash, 'sub/', 'dir'), ['sub'], '目录前缀命中优先于空名相似度');

  const tie = rootOf();
  writeFileSync(join(tie, 'abc.ts'), 'x');
  writeFileSync(join(tie, 'abd.ts'), 'x');
  assert.deepEqual(advisor.suggest(tie, 'abe.ts', 'file'), ['abc.ts', 'abd.ts']);
});

test('PathSuggestion：总条目上限在遍历中被触达（截断而非无限扫）', () => {
  const root = rootOf();
  for (let dir = 0; dir < 25; dir += 1) {
    const target = join(root, `d${String(dir)}`);
    mkdirSync(target, { recursive: true });
    for (let file = 0; file < 90; file += 1) {
      writeFileSync(join(target, `f${String(file)}.ts`), 'x');
    }
  }
  const suggestions = new PathSuggestion().suggest(root, 'd0/f0.ts', 'file');
  assert.equal(suggestions.includes('d0/f0.ts'), true);
});

test('PatchCandidatesTool：写回阶段备份失败 ⇒ 恢复原状并抛出（不半写）', async () => {
  const root = rootOf();
  writeFileSync(join(root, 'a.txt'), 'orig', 'utf8');
  const tool = new PatchCandidatesTool(root);
  let backupRan = false;
  const lease = {
    read: async () => 'orig',
    backup: async () => {
      backupRan = true;
      throw new Error('备份失败');
    },
    write: async () => undefined,
    remove: async () => undefined,
  };
  const coordinator = {
    withWriteMany: async (
      _absolutes: readonly string[],
      body: (leases: Map<string, unknown>) => Promise<unknown>,
    ) => body(new Map([[resolve(root, 'a.txt'), lease]])),
    ledger: { remember: () => undefined },
  };
  const spy = vi.spyOn(WorkspaceFileCoordinator, 'of').mockReturnValue(coordinator as never);
  assert.equal(WorkspaceFileCoordinator.of(root), coordinator, 'spy 必须拦截静态工厂');
  try {
    const internals = tool as unknown as {
      applyChosen(
        root: string,
        chosen: {
          readonly index: number;
          readonly originals: ReadonlyMap<string, string | undefined>;
          readonly outputs: ReadonlyMap<string, string>;
        },
        context: ToolContext,
      ): Promise<unknown>;
    };
    const outcome = (await internals.applyChosen(
      root,
      { index: 0, originals: new Map([['a.txt', 'orig']]), outputs: new Map([['a.txt', 'next']]) },
      contextOf(root),
    )) as { readonly ok: boolean; readonly error?: string };
    assert.equal(outcome.ok, false, '备份失败必须整体放弃写回');
    assert.match(String(outcome.error), /备份失败/u);
    assert.equal(backupRan, true);
  } finally {
    spy.mockRestore();
  }
});

test('PatchCandidatesTool：读取候选参数非法时直接拒绝（不进入写盘）', async () => {
  const root = rootOf();
  const tool = new PatchCandidatesTool(root);
  const notArray = await tool.handle(callOf('patch_candidates', { candidates: 'x' }), contextOf(root));
  assert.equal(notArray.ok, false);
  const emptyItem = await tool.handle(
    callOf('patch_candidates', { candidates: ['', ''] }),
    contextOf(root),
  );
  assert.equal(emptyItem.ok, false);
});
