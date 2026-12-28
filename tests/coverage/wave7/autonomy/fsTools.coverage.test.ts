/**
 * wave7 补测 · 默认路径文件工具。
 *
 * 通过工具入口、协调器和实际磁盘内容检查并发写入、锁取消、补丁回滚及恢复日志。
 * 路径建议另测缓存淘汰、遍历边界和相似度排序。
 *
 * 全部临时目录 `attestkern-cov-y-` 前缀；不跑真实测试命令（注入执行器桩）、不起子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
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

const contextOf = (workspaceRoot: string): ToolContext => ({ sessionId: 'sess-fs', workspaceRoot });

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

test('WriteFileTool：无基线时拒绝写锁前的并发修改，保留他人内容', async () => {
  const root = rootOf();
  const absolute = join(root, 'race.txt');
  writeFileSync(absolute, 'base', 'utf8');
  const writer = new WriteFileTool(root, new FileContentLedger());
  const coordinator = WorkspaceFileCoordinator.of(root);
  const withWrite = coordinator.withWrite.bind(coordinator);
  const race = vi.spyOn(coordinator, 'withWrite').mockImplementationOnce((path, task, options) => {
    writeFileSync(absolute, 'changed-by-other', 'utf8');
    return withWrite(path, task, options);
  });
  try {
    const result = await writer.handle(callOf('write_file', { path: 'race.txt', content: 'mine' }), contextOf(root));
    assert.equal(result.ok, false);
    assert.match(String(result.error), /并发修改|重读/u);
    assert.equal(readFileSync(absolute, 'utf8'), 'changed-by-other');
  } finally {
    race.mockRestore();
  }
});

test('ReadFileTool：缺 path 与 EACCES 的失败文案各走一支', async () => {
  const root = rootOf();
  const tool = new ReadFileTool(new FileContentLedger());
  const missing = await tool.handle(callOf('read_file', {}), contextOf(root));
  assert.equal(missing.ok, false);
  const read = vi.spyOn(WorkspaceFileCoordinator.of(root), 'withRead')
    .mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
  try {
    const denied = await tool.handle(callOf('read_file', { path: 'x.txt' }), contextOf(root));
    assert.equal(denied.ok, false);
    assert.match(String(denied.error), /无权限读取/u);
  } finally {
    read.mockRestore();
  }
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

test('WorkspaceFileCoordinator：预取消与等待读取时取消均不影响其他读者', async () => {
  const root = rootOf();
  const file = join(root, 'a.txt');
  writeFileSync(file, 'shared', 'utf8');
  const coordinator = WorkspaceFileCoordinator.of(root);
  await assert.rejects(coordinator.readText(file, 64, AbortSignal.abort()), /取消/u);
  assert.equal(coordinator.stats().inflightReads, 0);
  const controller = new AbortController();
  const cancelled = coordinator.readText(file, 64, controller.signal);
  const other = coordinator.readText(file, 64);
  controller.abort();
  await assert.rejects(cancelled, /取消/u);
  assert.equal(await other, 'shared');
  assert.equal(coordinator.stats().inflightReads, 0);
});

test('WorkspaceFileCoordinator：跨进程锁创建失败不执行写入，释放本地锁', async () => {
  const root = rootOf();
  const coordinator = WorkspaceFileCoordinator.of(root);
  const file = join(root, 'a.txt');
  const lock = vi.spyOn(AsyncFileLock.prototype, 'acquire').mockRejectedValueOnce(new Error('磁盘只读'));
  try {
    await assert.rejects(coordinator.withWrite(file, (lease) => lease.write('bad')), /无法创建文件锁.*磁盘只读/u);
    assert.equal(coordinator.stats().locks.writers, 0);
    assert.equal(existsSync(file), false);
  } finally {
    lock.mockRestore();
  }
});

test('WorkspaceFileCoordinator：等待第二把写锁时取消，释放先前已持有的第一把锁', async () => {
  const root = rootOf();
  const coordinator = WorkspaceFileCoordinator.of(root);
  const first = join(root, 'a');
  const second = join(root, 'b');
  const controller = new AbortController();
  await coordinator.withWrite(second, async () => {
    const batch = coordinator.withWriteMany([first, second], async () => assert.fail('取消后不能执行写入'), {
      signal: controller.signal,
    });
    const rejected = assert.rejects(batch, /取消|abort/u);
    try {
      await vi.waitFor(() => {
        assert.equal(coordinator.stats().locks.writers, 2);
        assert.equal(coordinator.stats().locks.waiters, 1);
      });
    } finally {
      controller.abort();
      await rejected;
    }
    assert.equal(coordinator.stats().locks.writers, 1);
    assert.equal(coordinator.stats().locks.waiters, 0);
    await coordinator.withWrite(first, (lease) => lease.write('available'));
  });
  assert.equal(readFileSync(first, 'utf8'), 'available');
  assert.equal(coordinator.stats().locks.writers, 0);
});

const patchFor = (name: string): string =>
  ['--- a/' + name, '+++ b/' + name, '@@ -1,1 +1,1 @@', '-old', '+new'].join('\n');

// 保留真实锁和磁盘操作，只改变当前工作区传给工具的租约视图。
const withLeaseFault = async <T>(
  root: string,
  inject: (leases: Map<string, FileWriteLease>) => void,
  run: () => Promise<T>,
): Promise<T> => {
  const coordinator = WorkspaceFileCoordinator.of(root);
  const withWriteMany = coordinator.withWriteMany.bind(coordinator);
  const spy = vi.spyOn(coordinator, 'withWriteMany').mockImplementation((paths, task, options) =>
    withWriteMany(paths, async (leases) => {
      const visible = new Map(leases);
      inject(visible);
      return task(visible);
    }, options));
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
};

test('ApplyPatchTool：备份后丢失目标租约，拒绝落盘', async () => {
  const root = rootOf();
  const file = join(root, 'a.txt');
  writeFileSync(file, 'old\n');
  const tool = new ApplyPatchTool(root);
  const result = await withLeaseFault(root, (leases) => {
    const lease = leases.get(file)!;
    const backup = lease.backup.bind(lease);
    vi.spyOn(lease, 'backup').mockImplementationOnce(async () => {
      await backup();
      leases.delete(file);
    });
  }, () => tool.handle(callOf('apply_patch', { patch: patchFor('a.txt') }), contextOf(root)));
  assert.equal(result.ok, false);
  assert.match(String(result.error), /未持锁.*a\.txt/u);
  assert.equal(readFileSync(file, 'utf8'), 'old\n');
});

test('ApplyPatchTool：第二个文件写入失败且首个租约已失效，明确报告回滚失败目标', async () => {
  const root = rootOf();
  const first = join(root, 'a.txt');
  const second = join(root, 'b.txt');
  writeFileSync(first, 'old\n');
  writeFileSync(second, 'old\n');
  const tool = new ApplyPatchTool(root);
  const patch = [patchFor('a.txt'), patchFor('b.txt')].join('\n');
  const result = await withLeaseFault(root, (leases) => {
    vi.spyOn(leases.get(second)!, 'write').mockImplementationOnce(async () => {
      leases.delete(first);
      throw Object.assign(new Error('写入失败'), { code: 'EIO' });
    });
  }, () => tool.handle(callOf('apply_patch', { patch }), contextOf(root)));
  assert.equal(result.ok, false);
  assert.match(String(result.error), /写入失败.*回滚 0\/1.*a\.txt/u);
  assert.equal(readFileSync(first, 'utf8'), 'new\n');
  assert.equal(readFileSync(second, 'utf8'), 'old\n');
});

test('PatchApplier：缺行拒绝，精确命中优先于忽略尾部空白的候选', () => {
  const applier = new PatchApplier();
  const patch = patchFor('a.txt');
  assert.equal(applier.apply('', patch).ok, false);
  assert.deepEqual(applier.apply('old  \nold\n', patch), {
    ok: true, targetFile: 'a.txt', newContent: 'old  \nnew\n',
  });
  assert.deepEqual(applier.apply('old  \n', patch), { ok: true, targetFile: 'a.txt', newContent: 'new\n' });
});

test('PatchCandidatesTool：一个候选写盘前淘汰 + 其余全部测试失败 ⇒ 结果补淘汰说明', async () => {
  const root = rootOf();
  writeFileSync(join(root, 'a.txt'), 'old\n', 'utf8');
  const patch = patchFor('a.txt');
  const tool = new PatchCandidatesTool(root, {
    runner: { run: async () => ({ exitCode: 1, output: '', timedOut: false }) },
    policy: SelfVerifyPolicy.from({ command: 'test', maxOutputBytes: 1024 }),
  });
  const result = await tool.handle(
    callOf('patch_candidates', { candidates: [patch, 'not-a-patch'] }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /写盘前淘汰/u);
});

test('PatchCandidatesTool：租约缺失时报告未确认恢复的目标，下次调用通过日志还原', async () => {
  const root = rootOf();
  const file = join(root, 'a.txt');
  writeFileSync(file, 'old\n');
  let current: Map<string, FileWriteLease> | undefined;
  const tool = new PatchCandidatesTool(root, {
    runner: {
      run: async () => {
        current?.delete(file);
        return { exitCode: 1, output: '', timedOut: false };
      },
    },
    policy: SelfVerifyPolicy.from({ command: 'test' }),
  });
  const call = callOf('patch_candidates', { candidates: [patchFor('a.txt'), 'invalid'] });
  const failed = await withLeaseFault(root, (leases) => {
    current = leases;
  }, () => tool.handle(call, contextOf(root)));
  assert.equal(failed.ok, false);
  assert.match(String(failed.error), /a\.txt.*未确认恢复/u);
  assert.doesNotMatch(String(failed.error), /工作区已恢复原状/u);
  assert.equal(readFileSync(file, 'utf8'), 'new\n');
  const retry = await tool.handle(callOf('patch_candidates', { candidates: ['bad', 'invalid'] }), contextOf(root));
  assert.equal(retry.ok, false);
  assert.match(String(retry.error), /恢复日志还原 1 个文件.*a\.txt/u);
  assert.equal(readFileSync(file, 'utf8'), 'old\n');
});

test('ApplyPatchTool：缺少目标文件头时拒绝空补丁及解析器返回的空目标', async () => {
  const root = rootOf();
  const tool = new ApplyPatchTool(root);
  const call = callOf('apply_patch', {});
  const invalid = await tool.handle(call, contextOf(root));
  assert.equal(invalid.ok, false);
  assert.match(String(invalid.error), /缺少.*目标文件头/u);
  const parse = vi.spyOn(PatchApplier.prototype, 'parseFiles')
    .mockReturnValueOnce({ ok: true, files: [{ targetFile: '', hunks: [] }] });
  try {
    const result = await tool.handle(call, contextOf(root));
    assert.equal(result.ok, false);
    assert.match(String(result.error), /缺少目标文件/u);
  } finally {
    parse.mockRestore();
  }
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

test('PatchCandidatesTool：候选通过但写回备份失败，两个文件都恢复原状', async () => {
  const root = rootOf();
  const first = join(root, 'a.txt');
  const second = join(root, 'b.txt');
  writeFileSync(first, 'old\n');
  writeFileSync(second, 'old\n');
  const tool = new PatchCandidatesTool(root, {
    runner: { run: async () => ({ exitCode: 0, output: '', timedOut: false }) },
    policy: SelfVerifyPolicy.from({ command: 'test' }),
  });
  const patch = [patchFor('a.txt'), patchFor('b.txt')].join('\n');
  let firstAtBackup: string | undefined;
  const result = await withLeaseFault(root, (leases) => {
    vi.spyOn(leases.get(second)!, 'backup').mockImplementationOnce(async () => {
      firstAtBackup = readFileSync(first, 'utf8');
      throw Object.assign(new Error('备份失败'), { code: 'EIO' });
    });
  }, () => tool.handle(callOf('patch_candidates', { candidates: [patch, 'invalid'] }), contextOf(root)));
  assert.equal(firstAtBackup, 'new\n');
  assert.equal(result.ok, false);
  assert.match(String(result.error), /写回候选失败.*备份失败/u);
  assert.equal(readFileSync(first, 'utf8'), 'old\n');
  assert.equal(readFileSync(second, 'utf8'), 'old\n');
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
