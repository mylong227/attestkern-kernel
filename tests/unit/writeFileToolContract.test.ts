/**
 * write_file 工具契约判据（真文件、真租约、真落盘；基线由真实的 read_file 建立）。
 *
 * 钉住的行为：新建 / 覆盖（`.bak`）/ 逐字节相同即「无变化」、路径纪律、
 * 会话基线三方合并（基线仍新鲜直写 / 不同区域自动合并并提示复核 / 同一字符区间冲突拒绝 /
 * 磁盘已包含本次改动 / 我方已包含对方改动）、文件被外部删除后不得复活、
 * 无基线时等锁期间被改 ⇒ 拒绝、读不到不等于新建、父目录自动创建、取消信号、上下文根优先。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WriteFileTool } from '../../src/kernel/adapters/tool/fs/writeFileTool.ts';
import { ReadFileTool } from '../../src/kernel/adapters/tool/fs/readFileTool.ts';
import { FileContentLedger } from '../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, path: string, content?: string): ToolCall => ({
  id,
  name: 'write_file',
  arguments: content === undefined ? { path } : { path, content },
});

/** 让 s1 会话真实读过该文件（建立会话基线）。 */
const readBy = (dir: string, path: string): Promise<unknown> =>
  new ReadFileTool().handle({ id: 'read', name: 'read_file', arguments: { path } }, ctxOf(dir));

const exists = async (path: string): Promise<boolean> =>
  readFile(path, 'utf8').then(
    () => true,
    () => false,
  );

/** 在临时工作区内放一个两行文件执行，并在收尾时清掉协调器缓存。 */
const withTemp = async <T>(fn: (dir: string, file: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-write-'));
  try {
    await writeFile(join(dir, 'a.txt'), 'L1\nL2\n', 'utf8');
    await mkdir(join(dir, 'sub'));
    return await fn(dir, join(dir, 'a.txt'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

type WithWrite = <T>(
  absolutePath: string,
  task: (lease: unknown) => Promise<T>,
  options: { readonly signal?: AbortSignal | undefined },
) => Promise<T>;

/** 在 write_file 持有写锁、执行写入之前介入（模拟等锁期间的外部改动）。只作用于本工作区的协调器缓存实例。 */
const withIntervention = async <T>(root: string, intervene: () => Promise<void>, fn: () => Promise<T>): Promise<T> => {
  const coordinator = WorkspaceFileCoordinator.of(root);
  const slot = coordinator as unknown as { withWrite?: WithWrite };
  const real = (slot.withWrite ?? coordinator.withWrite).bind(coordinator) as WithWrite;
  slot.withWrite = (absolutePath, task, options) =>
    real(absolutePath, async (lease) => {
      await intervene();
      return task(lease);
    }, options);
  try {
    return await fn();
  } finally {
    delete slot.withWrite;
  }
};

test('⓪ 工具定义：名称 write_file，必填 path / content', () => {
  const definition = new WriteFileTool(process.cwd()).definition;
  assert.equal(definition.name, 'write_file');
  assert.deepEqual(Object.keys(definition.parameters.properties ?? {}), ['path', 'content']);
  assert.deepEqual(definition.parameters.required, ['path', 'content']);
});

test('① 新建：写入成功，没有东西可备份所以不生成 .bak，账本基线同步推进', async () => {
  await withTemp(async (dir) => {
    const file = join(dir, 'new.txt');
    const coordinator = WorkspaceFileCoordinator.of(dir);
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'new.txt', 'hello\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('new.txt', undefined, 'hello\n')],
      output: '已写入 new.txt',
    });
    assert.equal(await readFile(file, 'utf8'), 'hello\n');
    assert.equal(await exists(`${file}.bak`), false);
    assert.equal(coordinator.ledger.baselineTextOf(file, 's1'), 'hello\n');
    assert.equal(coordinator.ledger.changedSince(file, 'hello\n', 's1'), false);
  });
});

test('② 覆盖未读过的文件（无基线、无并发改动）：照常写入，`.bak` 留原文', async () => {
  await withTemp(async (dir, file) => {
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'rewritten\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('a.txt', 'L1\nL2\n', 'rewritten\n', { backupDigest: FileContentLedger.hashOf('L1\nL2\n') })],
      output: '已写入 a.txt',
    });
    assert.equal(await readFile(file, 'utf8'), 'rewritten\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'L1\nL2\n');
  });
});

test('③ 内容与磁盘现状逐字节相同：如实回报无变化，不写盘、不生成 .bak', async () => {
  await withTemp(async (dir, file) => {
    const tool = new WriteFileTool(dir);
    const first = await tool.handle(callOf('c1', 'a.txt', 'L1\nL2\n'), ctxOf(dir));
    assert.deepEqual(first, {
      callId: 'c1',
      ok: true,
      writeEvidence: [],
      output: '无变化: a.txt 内容与本会话读取到的现状逐字节相同，未写盘、未生成 .bak。',
    });
    assert.equal(await exists(`${file}.bak`), false);
    // 内容为空串的新文件是「新建空文件」，不是无变化。
    const empty = await tool.handle(callOf('c2', 'empty.txt', ''), ctxOf(dir));
    assert.deepEqual(empty, { callId: 'c2', ok: true, writeEvidence: [FileContentLedger.change('empty.txt', undefined, '')], output: '已写入 empty.txt' });
    assert.equal(await readFile(join(dir, 'empty.txt'), 'utf8'), '');
  });
});

test('④ 路径纪律：越界拒绝并给出可写根与示例', async () => {
  await withTemp(async (dir) => {
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', '../escape.txt', 'x'), ctxOf(dir)), {
      callId: 'c',
      ok: false,
      error:
        `路径越界: "../escape.txt" 不在工作区内。工作区根目录为 ${dir}，` +
        `请改用相对此根目录的路径（例如 examples/plugins/demo-string/index.js）`,
    });
  });
});

test('⑤ 会话基线仍然新鲜（读过、没人动过）：直接覆盖', async () => {
  await withTemp(async (dir, file) => {
    await readBy(dir, 'a.txt');
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'L1\nL2-new\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('a.txt', 'L1\nL2\n', 'L1\nL2-new\n', { backupDigest: FileContentLedger.hashOf('L1\nL2\n') })],
      output: '已写入 a.txt',
    });
    assert.equal(await readFile(file, 'utf8'), 'L1\nL2-new\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'L1\nL2\n');
  });
});

test('⑥ 三方合并：别的会话改了别处 ⇒ 自动合并保留对方改动，并提示复核', async () => {
  await withTemp(async (dir, file) => {
    await readBy(dir, 'a.txt');
    await writeFile(file, 'L1\nL2-external\n', 'utf8');
    const coordinator = WorkspaceFileCoordinator.of(dir);
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'L1-new\nL2\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('a.txt', 'L1\nL2-external\n', 'L1-new\nL2-external\n', { backupDigest: FileContentLedger.hashOf('L1\nL2-external\n') })],
      output: '已写入 a.txt（自动三方合并：保留了其他会话的非重叠改动）；合并后的内容与本次提交不同，请复核。',
    });
    assert.equal(await readFile(file, 'utf8'), 'L1-new\nL2-external\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), 'L1\nL2-external\n');
    assert.equal(coordinator.ledger.baselineTextOf(file, 's1'), 'L1-new\nL2-external\n');
  });
});

test('⑦ 三方合并：双方改到同一字符区间 ⇒ 冲突，不写盘', async () => {
  await withTemp(async (dir, file) => {
    await readBy(dir, 'a.txt');
    await writeFile(file, 'L9\nL2\n', 'utf8');
    const result = await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'LX\nL2\n'), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^未写入 a\.txt：与另一会话的改动\*\*在同一区域冲突\*\*（第 1-1 行（我方 LX｜对方 L9））。为避免覆盖\/改错位置，本次未写盘；请 read_file 重读后基于最新内容重试。$/);
    assert.equal(await readFile(file, 'utf8'), 'L9\nL2\n');
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑧ 磁盘现状已包含本次改动（外加别处的改动）：无变化，不写盘', async () => {
  await withTemp(async (dir, file) => {
    await readBy(dir, 'a.txt');
    await writeFile(file, 'LX\nL2\nL3-external\n', 'utf8');
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'LX\nL2\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [],
      output: '无变化: a.txt 磁盘现状已包含本次改动（其他会话无重叠修改），未写盘。',
    });
    assert.equal(await readFile(file, 'utf8'), 'LX\nL2\nL3-external\n');
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑨ 本次提交在别处也有改动、并原样包含对方的改动：合并结果与提交相同，不提示复核', async () => {
  await withTemp(async (dir, file) => {
    await writeFile(file, 'L1\nL2\nL3\n', 'utf8');
    await readBy(dir, 'a.txt');
    await writeFile(file, 'L1\nL2\nL3-external\n', 'utf8');
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'L1-new\nL2\nL3-external\n'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('a.txt', 'L1\nL2\nL3-external\n', 'L1-new\nL2\nL3-external\n', { backupDigest: FileContentLedger.hashOf('L1\nL2\nL3-external\n') })],
      output: '已写入 a.txt（自动三方合并：保留了其他会话的非重叠改动）',
    });
    assert.equal(await readFile(file, 'utf8'), 'L1-new\nL2\nL3-external\n');
  });
});

test('⑩ 读过之后文件被外部删除：拒绝写入，不得把它复活', async () => {
  await withTemp(async (dir, file) => {
    await readBy(dir, 'a.txt');
    await rm(file);
    const result = await new WriteFileTool(dir).handle(callOf('c', 'a.txt', 'L1\nL2\n'), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^a\.txt 自上次读取后已被本工具链之外改动（你的基线 [0-9a-f]{12}，当前 [0-9a-f]{12}；文件已被外部删除）（例如 shell 重定向、编辑器或其他会话）。为避免覆盖这些改动，本次写入已被拒绝。请先 read_file 重新读取该文件、确认现状后再次写入。$/);
    assert.equal(await exists(file), false);
  });
});

test('⑪ 没有基线时等锁期间被改：拒绝并说明；没被改则照常写入', async () => {
  await withTemp(async (dir, file) => {
    const tool = new WriteFileTool(dir);
    const raced = await withIntervention(dir, () => writeFile(file, 'L1\nL2\nL3\n', 'utf8'), () =>
      tool.handle(callOf('c1', 'a.txt', 'mine\n'), ctxOf(dir)),
    );
    assert.deepEqual(raced, {
      callId: 'c1',
      ok: false,
      error:
        '未写入 a.txt：操作开始后、拿到写锁前被其他会话/进程修改（第 3 行起 -0 行 / +1 行（总行数 2 → 3））。' +
        '为避免覆盖并发修改，本次写入已被拒绝；请 read_file 重读后重试。',
    });
    assert.equal(await readFile(file, 'utf8'), 'L1\nL2\nL3\n');

    const untouched = await withIntervention(dir, async () => undefined, () => tool.handle(callOf('c2', 'a.txt', 'mine\n'), ctxOf(dir)));
    assert.deepEqual(untouched, {
      callId: 'c2', ok: true, output: '已写入 a.txt',
      writeEvidence: [FileContentLedger.change('a.txt', 'L1\nL2\nL3\n', 'mine\n', { backupDigest: FileContentLedger.hashOf('L1\nL2\nL3\n') })],
    });
    assert.equal(await readFile(file, 'utf8'), 'mine\n');
  });
});

test('⑫ 读不到不等于新建：目标是目录时按原始错误失败', async () => {
  await withTemp(async (dir) => {
    const result = await new WriteFileTool(dir).handle(callOf('c', 'sub', 'x'), ctxOf(dir));
    assert.equal(result.callId, 'c');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^EISDIR/);
    assert.equal(await stat(join(dir, 'sub')).then(() => true, () => false), true);
  });
});

test('⑬ 父目录不存在：自动逐级创建', async () => {
  await withTemp(async (dir) => {
    assert.deepEqual(await new WriteFileTool(dir).handle(callOf('c', 'deep/nested/x.txt', 'x'), ctxOf(dir)), {
      callId: 'c',
      ok: true,
      writeEvidence: [FileContentLedger.change('deep/nested/x.txt', undefined, 'x')],
      output: '已写入 deep/nested/x.txt',
    });
    assert.equal(await readFile(join(dir, 'deep', 'nested', 'x.txt'), 'utf8'), 'x');
  });
});

test('⑭ 会话已取消：等锁即被拒，不写任何文件', async () => {
  await withTemp(async (dir) => {
    const result = await new WriteFileTool(dir).handle(callOf('c', 'cancelled.txt', 'x'), { ...ctxOf(dir), signal: AbortSignal.abort() });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /锁已取消/);
    assert.equal(await exists(join(dir, 'cancelled.txt')), false);
  });
});

test('⑮ 子智能体上下文根优先；显式注入的账本承担基线', async () => {
  await withTemp(async (_dir, configured) => {
    await withTemp(async (isolated, file) => {
      const custom = new FileContentLedger();
      custom.observe(file, 'L1\nL2\n', 'sub-1');
      await writeFile(file, 'L1\nL2-external\n', 'utf8');
      const result = await new WriteFileTool(configured, custom).handle(callOf('c', 'a.txt', 'L1-new\nL2\n'), ctxOf(isolated, 'sub-1'));
      assert.equal(result.ok, true);
      assert.equal(await readFile(file, 'utf8'), 'L1-new\nL2-external\n');
      assert.equal(await readFile(configured, 'utf8'), 'L1\nL2\n');
      assert.equal(custom.baselineTextOf(file, 'sub-1'), 'L1-new\nL2-external\n');
      assert.equal(WorkspaceFileCoordinator.of(isolated).ledger.baselineOf(file, 'sub-1'), undefined);
    });
  });
});

test('⑯ 缺 content 或不是字符串 ⇒ 拒绝且一个字节不写；显式空串仍可清空', async () => {
  await withTemp(async (dir, file) => {
    const tool = new WriteFileTool(dir);
    // 端口的 schema 校验挡不到直接调 handle 的路径：这里必须自己守住（缺省写入会静默清空已有文件）。
    const message = (received: string): string =>
      `content 必须是字符串（收到${received}）；本次未写入。省略 content 不是清空——确认清空请显式传空串`;
    assert.deepEqual(await tool.handle(callOf('c1', 'a.txt'), ctxOf(dir)), { callId: 'c1', ok: false, error: message('缺省') });
    assert.deepEqual(
      await tool.handle({ id: 'c2', name: 'write_file', arguments: { path: 'a.txt', content: null } }, ctxOf(dir)),
      { callId: 'c2', ok: false, error: message(' object') },
    );
    assert.deepEqual(
      await tool.handle({ id: 'c3', name: 'write_file', arguments: { path: 'a.txt', content: 42 } }, ctxOf(dir)),
      { callId: 'c3', ok: false, error: message(' number') },
    );
    assert.equal(await readFile(file, 'utf8'), 'L1\nL2\n', '已有文件不得被清空');
    assert.equal(await exists(`${file}.bak`), false, '没有写入就不留备份');
    assert.equal((await tool.handle(callOf('c4', 'a.txt', ''), ctxOf(dir))).ok, true);
    assert.equal(await readFile(file, 'utf8'), '', '显式空串 = 确认清空');
  });
});
