/**
 * apply_patch 工具契约判据（真文件、真租约、真落盘）。
 *
 * 该工具在默认工具集里负责改写用户文件，本文件把类文档承诺的行为逐条钉住：
 * 1. 解析期原子：非 unified diff / `/dev/null` / 无 hunk ⇒ 失败且不落盘；
 * 2. 应用期原子：多文件补丁任一段失败 ⇒ 一个字节都不写；
 * 3. 落盘两阶段：准备（`.bak`）失败 ⇒ 不写；提交失败 ⇒ 回滚（存在的还原、新建的删除），账本同步退回；
 * 4. 会话基线三方合并：不同区域自动合并，同区域冲突拒绝，基线过期且补丁无法应用时拒绝；
 * 5. 如实回报：变更 / 无变化 / 自动合并分开陈述；
 * 6. 路径纪律：`path` 仅覆盖单文件头、越界拒绝、读不到不当成新建、子智能体上下文根优先。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ApplyPatchTool } from '../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { FileContentLedger } from '../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import {
  WorkspaceFileCoordinator,
  type FileWriteLease,
} from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

/** 工具上下文（sessionId 决定会话基线归属）。 */
const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, patch: string, path?: string): ToolCall => ({
  id,
  name: 'apply_patch',
  arguments: path === undefined ? { patch } : { patch, path },
});

/** 单行替换补丁（unified diff；`at` 为 1 起始行号）。 */
const replaceLine = (file: string, at: number, oldLine: string, newLine: string): string =>
  [`--- a/${file}`, `+++ b/${file}`, `@@ -${at},1 +${at},1 @@`, `-${oldLine}`, `+${newLine}`, ''].join('\n');

/** 新建文件补丁（不存在的目标 → 若干行）。 */
const createFile = (file: string, lines: readonly string[]): string =>
  ['--- /dev/null', `+++ b/${file}`, `@@ -0,0 +1,${String(lines.length)} @@`, ...lines.map((line) => `+${line}`), ''].join('\n');

/** 只含上下文行的补丁（应用后内容逐字节不变）。 */
const contextOnly = (file: string, at: number, line: string): string =>
  [`--- a/${file}`, `+++ b/${file}`, `@@ -${at},1 +${at},1 @@`, ` ${line}`, ''].join('\n');

/** 在已有行之后追加一行（上下文行 + 新增行）。 */
const appendLine = (file: string, at: number, contextLine: string, newLine: string): string =>
  [`--- a/${file}`, `+++ b/${file}`, `@@ -${at},1 +${at},2 @@`, ` ${contextLine}`, `+${newLine}`, ''].join('\n');

const exists = async (path: string): Promise<boolean> =>
  readFile(path, 'utf8').then(
    () => true,
    () => false,
  );

/** 在临时工作区内执行并在收尾时清掉协调器缓存。 */
const withTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-apply-'));
  try {
    return await fn(dir);
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

/** 注入到某个目标租约上的故障点。 */
interface LeaseFault {
  readonly onWrite?: boolean | undefined;
  readonly onBackup?: boolean | undefined;
}

/** 租约代理：只把指定故障点换成抛错，其余原样转发给真实租约（磁盘 I/O 仍真实发生）。 */
class FaultyLease implements FileWriteLease {
  public readonly absolutePath: string;

  public constructor(
    private readonly inner: FileWriteLease,
    private readonly fault: LeaseFault,
  ) {
    this.absolutePath = inner.absolutePath;
  }

  public read(): Promise<string | undefined> {
    return this.inner.read();
  }

  public async write(content: string): Promise<void> {
    if (this.fault.onWrite === true) throw new Error('ENOSPC: no space left on device (simulated)');
    await this.inner.write(content);
  }

  public async backup(): Promise<void> {
    if (this.fault.onBackup === true) throw new Error('EACCES: backup denied (simulated)');
    await this.inner.backup();
  }

  public remove(): Promise<void> {
    return this.inner.remove();
  }

  public guard(): void {
    this.inner.guard();
  }
}

type WithWriteMany = <T>(
  absolutePaths: readonly string[],
  task: (leases: ReadonlyMap<string, FileWriteLease>) => Promise<T>,
  options: { readonly signal?: AbortSignal | undefined },
) => Promise<T>;

/**
 * 在工具拿到写锁的瞬间介入：`beforeLock` 在加锁前执行（模拟等锁期间的外部改动），
 * `faultOf` 决定哪些目标拿到带故障的租约。只作用于本工作区的协调器缓存实例，结束后还原。
 */
const withLeaseSeam = async <T>(
  root: string,
  seam: {
    readonly beforeLock?: (() => Promise<void>) | undefined;
    readonly faultOf?: ((absolutePath: string) => LeaseFault | undefined) | undefined;
  },
  fn: () => Promise<T>,
): Promise<T> => {
  const coordinator = WorkspaceFileCoordinator.of(root);
  const slot = coordinator as unknown as { withWriteMany?: WithWriteMany };
  const real = (slot.withWriteMany ?? coordinator.withWriteMany).bind(coordinator) as WithWriteMany;
  slot.withWriteMany = async (paths, task, options) => {
    if (seam.beforeLock !== undefined) await seam.beforeLock();
    return real(
      paths,
      (leases) => {
        if (seam.faultOf === undefined) return task(leases);
        return task(
          new Map(
            [...leases].map(([key, lease]) => {
              const fault = seam.faultOf?.(key);
              return [key, fault === undefined ? lease : new FaultyLease(lease, fault)] as const;
            }),
          ),
        );
      },
      options,
    );
  };
  try {
    return await fn();
  } finally {
    delete slot.withWriteMany;
  }
};

test('⓪ 工具定义：名称 apply_patch，必填 patch，可选 path', () => {
  const definition = new ApplyPatchTool(process.cwd()).definition;
  assert.equal(definition.name, 'apply_patch');
  assert.deepEqual(Object.keys(definition.parameters.properties ?? {}).sort(), ['patch', 'path']);
  assert.deepEqual(definition.parameters.required, ['patch']);
});

test('① 解析期原子：三种非法补丁都失败、带格式示例、且不落盘', async () => {
  await withTemp(async (dir) => {
    const tool = new ApplyPatchTool(dir);
    const cases: readonly (readonly [string, string, RegExp])[] = [
      ['自定义头', '*** Begin Patch\n*** Update File: a.txt\n@@\n-x\n+y\n*** End Patch', /patch 缺少 \+\+\+ 目标文件头/],
      ['删除文件', '--- a/a.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-x\n', /\/dev\/null（删除文件）尚未支持/],
      ['无 hunk', '--- a/a.txt\n+++ b/a.txt\n', /patch 中 a\.txt 缺少有效 @@ hunk/],
    ];
    for (const [id, patch, expected] of cases) {
      const result = await tool.handle(callOf(id, patch), ctxOf(dir));
      assert.equal(result.callId, id);
      assert.equal(result.ok, false, id);
      assert.match(result.error ?? '', expected);
      assert.match(result.error ?? '', /@@ -1,2 \+1,2 @@/, `${id}：应附带最小可用格式示例`);
    }
    assert.deepEqual(await readdir(dir), []);
  });
});

test('①-b 同一文件拆成两个 +++ 段 ⇒ 拒绝（否则后段覆盖前段、静默丢改动；2026-12-12 CR4）', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo\nthree\n', 'utf8');
    // 两段各改一行：段间不累积，后写者用「基于原文」的结果覆盖前者。
    const patch = [
      replaceLine('a.txt', 2, 'two', 'TWO').trimEnd(),
      replaceLine('a.txt', 3, 'three', 'THREE').trimEnd(),
      '',
    ].join('\n');
    const result = await new ApplyPatchTool(dir).handle(callOf('dup', patch), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /同一文件出现多个 \+\+\+ 段/u);
    assert.equal(await readFile(file, 'utf8'), 'one\ntwo\nthree\n', '拒绝时不得落盘');
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('①-c 同一物理文件的等价写法（`./` 前缀）也按重复段拒绝（2026-12-12 CR5）', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.ts');
    await writeFile(file, 'one\ntwo\nthree\n', 'utf8');
    const patch = [
      replaceLine('a.ts', 2, 'two', 'TWO').trimEnd(),
      replaceLine('./a.ts', 3, 'three', 'THREE').trimEnd(),
      '',
    ].join('\n');
    const result = await new ApplyPatchTool(dir).handle(callOf('dup-normalized', patch), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /同一文件出现多个 \+\+\+ 段/u);
    assert.equal(await readFile(file, 'utf8'), 'one\ntwo\nthree\n', '拒绝时不得落盘');
  });
});

test('② 单文件：改写成功、生成 .bak、账本记住新基线', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo\nthree\n', 'utf8');
    const result = await new ApplyPatchTool(dir).handle(
      callOf('c2', replaceLine('a.txt', 2, 'two', 'TWO')),
      ctxOf(dir),
    );
    assert.deepEqual(result, {
      callId: 'c2',
      ok: true,
      writtenPaths: ['a.txt'],
      writeEvidence: [FileContentLedger.change('a.txt', 'one\ntwo\nthree\n', 'one\nTWO\nthree\n', { backupDigest: FileContentLedger.hashOf('one\ntwo\nthree\n') })],
      output: '补丁已应用，变更 1 个文件: a.txt',
    });
    assert.equal(await readFile(file, 'utf8'), 'one\nTWO\nthree\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'one\ntwo\nthree\n');
    assert.equal(
      WorkspaceFileCoordinator.of(dir).ledger.changedSince(file, 'one\nTWO\nthree\n', 's1'),
      false,
    );
  });
});

test('③ 多文件原子：第二段上下文不匹配 ⇒ 整份补丁不落盘、不生成 .bak', async () => {
  await withTemp(async (dir) => {
    const a = join(dir, 'a.txt');
    const b = join(dir, 'b.txt');
    await writeFile(a, 'one\n', 'utf8');
    await writeFile(b, 'bee\n', 'utf8');
    const patch = `${replaceLine('a.txt', 1, 'one', 'ONE')}${replaceLine('b.txt', 1, 'WRONG', 'B!')}`;
    const result = await new ApplyPatchTool(dir).handle(callOf('c3', patch), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^补丁应用失败: b\.txt: /);
    assert.equal(await readFile(a, 'utf8'), 'one\n');
    assert.equal(await readFile(b, 'utf8'), 'bee\n');
    assert.equal(await exists(`${a}.bak`), false);
    assert.equal(await exists(`${b}.bak`), false);
  });
});

test('④ 多文件成功：已有文件改写 + 子目录新建文件', async () => {
  await withTemp(async (dir) => {
    const a = join(dir, 'a.txt');
    await writeFile(a, 'one\ntwo\nthree\n', 'utf8');
    const patch = `${replaceLine('a.txt', 3, 'three', 'THREE')}${createFile('nested/new.txt', ['n1', 'n2'])}`;
    const result = await new ApplyPatchTool(dir).handle(callOf('c4', patch), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(result.output, '补丁已应用，变更 2 个文件: a.txt, nested/new.txt');
    assert.equal(await readFile(a, 'utf8'), 'one\ntwo\nTHREE\n');
    assert.equal(await readFile(join(dir, 'nested', 'new.txt'), 'utf8'), 'n1\nn2\n');
    assert.equal(await exists(`${a}.bak`), true);
    assert.equal(await exists(join(dir, 'nested', 'new.txt.bak')), false);
  });
});

test('⑤ 无变化如实回报：只含上下文行的补丁不改文件、不生成 .bak', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo\n', 'utf8');
    const result = await new ApplyPatchTool(dir).handle(callOf('c5', contextOnly('a.txt', 1, 'one')), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.deepEqual(result.writtenPaths, []);
    assert.match(result.output ?? '', /补丁已解析，但\*\*未改变任何文件\*\*（a\.txt）/);
    assert.equal(await readFile(file, 'utf8'), 'one\ntwo\n');
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑥ 部分无变化：变更与无变化分开陈述', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'a.txt'), 'one\n', 'utf8');
    await writeFile(join(dir, 'b.txt'), 'bee\n', 'utf8');
    const patch = `${replaceLine('a.txt', 1, 'one', 'ONE')}${contextOnly('b.txt', 1, 'bee')}`;
    const result = await new ApplyPatchTool(dir).handle(callOf('c6', patch), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.deepEqual(result.writtenPaths, ['a.txt']);
    assert.equal(result.output, '补丁已应用，变更 1 个文件: a.txt；另有 1 个文件无变化（b.txt）');
  });
});

test('⑦ path 仅覆盖单文件补丁的头；多文件补丁以头为准', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'actual.txt'), 'one\ntwo\n', 'utf8');
    await writeFile(join(dir, 'b.txt'), 'bee\n', 'utf8');
    const tool = new ApplyPatchTool(dir);
    const single = await tool.handle(callOf('c7a', replaceLine('wrong.txt', 2, 'two', 'TWO'), 'actual.txt'), ctxOf(dir));
    assert.equal(single.ok, true);
    assert.equal(single.output, '补丁已应用，变更 1 个文件: actual.txt');
    assert.equal(await readFile(join(dir, 'actual.txt'), 'utf8'), 'one\nTWO\n');
    assert.equal(await exists(join(dir, 'wrong.txt')), false);

    const multi = `${replaceLine('actual.txt', 1, 'one', 'ONE')}${replaceLine('b.txt', 1, 'bee', 'BEE')}`;
    const ignored = await tool.handle(callOf('c7b', multi, 'actual.txt'), ctxOf(dir));
    assert.equal(ignored.output, '补丁已应用，变更 2 个文件: actual.txt, b.txt');
    assert.equal(await readFile(join(dir, 'b.txt'), 'utf8'), 'BEE\n');
  });
});

test('⑧ 路径越界：path 参数与 +++ 头两条路都拒绝，越界文件不被创建', async () => {
  await withTemp(async (dir) => {
    const escape = `attestkern-apply-escape-${String(process.pid)}.txt`;
    const tool = new ApplyPatchTool(dir);
    const viaPath = await tool.handle(callOf('c8a', replaceLine('a.txt', 1, 'one', 'ONE'), `../${escape}`), ctxOf(dir));
    assert.equal(viaPath.ok, false);
    assert.equal(viaPath.error, `路径越界: ../${escape}`);

    const viaHeader = await tool.handle(callOf('c8b', replaceLine(`../${escape}`, 1, 'one', 'ONE')), ctxOf(dir));
    assert.equal(viaHeader.ok, false);
    assert.equal(viaHeader.error, `路径越界: ../${escape}`);
    assert.equal(await exists(join(dir, '..', escape)), false);
  });
});

test('⑨ 读不到不等于新建：目标是目录时失败，目录不被当新文件覆盖', async () => {
  await withTemp(async (dir) => {
    await mkdir(join(dir, 'dir.txt'));
    const result = await new ApplyPatchTool(dir).handle(callOf('c9', createFile('dir.txt', ['x'])), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^读取 dir\.txt 失败: /);
    await assert.rejects(readFile(join(dir, 'dir.txt'), 'utf8'));
  });
});

test('⑩ 子智能体上下文根优先：写入 context.workspaceRoot，配置根零落盘', async () => {
  await withTemp(async (configured) => {
    await withTemp(async (isolated) => {
      await writeFile(join(isolated, 'a.txt'), 'one\ntwo\n', 'utf8');
      const result = await new ApplyPatchTool(configured).handle(
        callOf('c10', replaceLine('a.txt', 2, 'two', 'TWO')),
        ctxOf(isolated, 'sub-1'),
      );
      assert.equal(result.ok, true);
      assert.equal(await readFile(join(isolated, 'a.txt'), 'utf8'), 'one\nTWO\n');
      assert.deepEqual(await readdir(configured), []);
    });
  });
});

test('⑪ 会话基线三方合并：双方改不同区域 ⇒ 自动合并，备份的是合并前磁盘现状', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const base = 'L1\nL2\nL3\nL4\nL5\nL6\n';
    const external = 'L1\nL2\nL3\nL4\nL5\nL6-external\n';
    await writeFile(file, base, 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, base, 's1');
    await writeFile(file, external, 'utf8');

    const result = await new ApplyPatchTool(dir).handle(callOf('c11', replaceLine('a.txt', 1, 'L1', 'L1-patched')), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.match(result.output ?? '', /^补丁已应用，变更 1 个文件: a\.txt\n［自动合并：/);
    assert.equal(await readFile(file, 'utf8'), 'L1-patched\nL2\nL3\nL4\nL5\nL6-external\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), external);
  });
});

test('⑫ 会话基线三方合并：同区域冲突 ⇒ 整份补丁不落盘', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const external = 'L1-external\nL2\nL3\n';
    await writeFile(file, 'L1\nL2\nL3\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'L1\nL2\nL3\n', 's1');
    await writeFile(file, external, 'utf8');

    const result = await new ApplyPatchTool(dir).handle(callOf('c12', replaceLine('a.txt', 1, 'L1', 'L1-patched')), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^未应用补丁 a\.txt：与另一会话的改动\*\*在同一区域冲突\*\*/);
    assert.match(result.error ?? '', /我方 L1-patched｜对方 L1-external/);
    assert.equal(await readFile(file, 'utf8'), external);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑬ 基线过期且补丁无法应用：按会话基线拒绝，并给出双方指纹', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const external = 'external-line\nrest\n';
    await writeFile(file, 'base-line\nrest\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'base-line\nrest\n', 's1');
    await writeFile(file, external, 'utf8');

    const result = await new ApplyPatchTool(dir).handle(
      callOf('c13', replaceLine('a.txt', 1, 'neither-here-nor-there', 'X')),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    const expected =
      `你的基线 ${FileContentLedger.shortHash(FileContentLedger.hashOf('base-line\nrest\n'))}，` +
      `当前 ${FileContentLedger.shortHash(FileContentLedger.hashOf(external))}`;
    assert.match(result.error ?? '', /^a\.txt 自上次读取后已被本工具链之外改动/);
    assert.ok((result.error ?? '').includes(expected), `应含双方指纹：${expected}`);
    assert.equal(await readFile(file, 'utf8'), external);
  });
});

test('⑭ 磁盘未背离基线但补丁对不上：退回普通应用失败', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'base-line\nrest\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'base-line\nrest\n', 's1');
    const result = await new ApplyPatchTool(dir).handle(
      callOf('c14', replaceLine('a.txt', 1, 'neither-here-nor-there', 'X')),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^补丁应用失败: a\.txt: /);
  });
});

test('⑮ 无基线且等锁期间被改：补丁无法在最新内容上应用 ⇒ 拒绝并说明原因', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const external = 'one-EXTERNAL\nthree\n';
    await writeFile(file, 'one\ntwo\nthree\n', 'utf8');
    await withLeaseSeam(
      dir,
      { beforeLock: async () => writeFile(file, external, 'utf8') },
      async () => {
        const result = await new ApplyPatchTool(dir).handle(callOf('c15', replaceLine('a.txt', 2, 'two', 'TWO')), ctxOf(dir));
        assert.equal(result.ok, false);
        assert.match(result.error ?? '', /^补丁未应用：等待写锁期间目标被其他会话\/进程修改（a\.txt：.+）/);
        assert.match(result.error ?? '', /本次一个字节都未写入/);
        assert.equal(await readFile(file, 'utf8'), external);
        assert.equal(await exists(`${file}.bak`), false);
      },
    );
  });
});

test('⑯ 准备阶段失败：一个字节都不写', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo\n', 'utf8');
    await withLeaseSeam(
      dir,
      { faultOf: (absolute) => (resolve(absolute) === resolve(file) ? { onBackup: true } : undefined) },
      async () => {
        const result = await new ApplyPatchTool(dir).handle(callOf('c16', replaceLine('a.txt', 2, 'two', 'TWO')), ctxOf(dir));
        assert.equal(result.ok, false);
        assert.match(result.error ?? '', /^补丁未落盘（准备阶段失败）: .+backup denied \(simulated\)/);
        assert.equal(await readFile(file, 'utf8'), 'one\ntwo\n');
        assert.equal(await exists(`${file}.bak`), false);
      },
    );
  });
});

test('⑰ 提交失败：已写的还原、新建的删除、账本同步退回', async () => {
  await withTemp(async (dir) => {
    const created = join(dir, 'new.txt');
    const kept = join(dir, 'old.txt');
    const bad = join(dir, 'bad.txt');
    await writeFile(kept, 'o1\no2\n', 'utf8');
    await writeFile(bad, 'b1\nb2\n', 'utf8');
    const patch =
      `${createFile('new.txt', ['n1'])}${replaceLine('old.txt', 1, 'o1', 'O1')}${replaceLine('bad.txt', 1, 'b1', 'B1')}`;
    await withLeaseSeam(
      dir,
      { faultOf: (absolute) => (resolve(absolute) === resolve(bad) ? { onWrite: true } : undefined) },
      async () => {
        const result = await new ApplyPatchTool(dir).handle(callOf('c17', patch), ctxOf(dir));
        assert.equal(result.ok, false);
        assert.match(result.error ?? '', /^补丁落盘失败: .+no space left on device \(simulated\)/);
        assert.match(result.error ?? '', /（已回滚 2 个文件，工作区保持补丁前状态）$/);
      },
    );
    assert.equal(await exists(created), false);
    assert.equal(await readFile(kept, 'utf8'), 'o1\no2\n');
    assert.equal(await readFile(bad, 'utf8'), 'b1\nb2\n');
    const ledger = WorkspaceFileCoordinator.of(dir).ledger;
    assert.equal(ledger.changedSince(kept, 'o1\no2\n', 's1'), false);
    assert.equal(ledger.baselineOf(created, 's1'), undefined);
  });
});

test('⑱ 已中止的信号：拿锁前即失败，不写任何文件', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo\n', 'utf8');
    const result = await new ApplyPatchTool(dir).handle(callOf('c18', replaceLine('a.txt', 2, 'two', 'TWO')), {
      ...ctxOf(dir),
      signal: AbortSignal.abort(),
    });
    assert.equal(result.ok, false);
    assert.equal(await readFile(file, 'utf8'), 'one\ntwo\n');
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑲ 显式注入的账本：基线合并与写后记账都走该账本，而非协调器账本', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    const base = 'L1\nL2\nL3\nL4\n';
    const external = 'L1\nL2\nL3\nL4-external\n';
    await writeFile(file, base, 'utf8');
    const custom = new FileContentLedger();
    custom.remember(file, base, 's1');
    await writeFile(file, external, 'utf8');

    const result = await new ApplyPatchTool(dir, custom).handle(callOf('c19', replaceLine('a.txt', 1, 'L1', 'L1-patched')), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(await readFile(file, 'utf8'), 'L1-patched\nL2\nL3\nL4-external\n');
    assert.equal(custom.changedSince(file, 'L1-patched\nL2\nL3\nL4-external\n', 's1'), false);
    assert.equal(WorkspaceFileCoordinator.of(dir).ledger.baselineOf(file, 's1'), undefined);
  });
});

test('㉑ 新建文件的末行换行：显式末尾空 `+` 行保留为一个空行', async () => {
  await withTemp(async (dir) => {
    const result = await new ApplyPatchTool(dir).handle(callOf('c21', createFile('blank.txt', ['a', ''])), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(await readFile(join(dir, 'blank.txt'), 'utf8'), 'a\n\n');
  });
});

test('㉒ 已有文件原本没有末行换行：改写后依然没有（补换行只作用于空文件/新建）', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\ntwo', 'utf8');
    const result = await new ApplyPatchTool(dir).handle(callOf('c22', replaceLine('a.txt', 2, 'two', 'TWO')), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(await readFile(file, 'utf8'), 'one\nTWO');
  });
});

test('㉓ 已有文件带末行换行：追加一行后仍然只有一个换行', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'one\n', 'utf8');
    const result = await new ApplyPatchTool(dir).handle(callOf('c21', appendLine('a.txt', 1, 'one', 'two')), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(await readFile(file, 'utf8'), 'one\ntwo\n');
  });
});
