/**
 * edit 工具契约判据（真文件、真租约、真落盘）。
 *
 * 钉住的行为：唯一匹配才改写（多处命中 ⇒ 拒绝并给出行动建议，或显式 replace_all）、
 * 两级模糊匹配的如实标注、无变化与删除的回报、预览上限、路径纪律与读取失败的可行动文案、
 * CRLF 文件行尾继承、会话基线三方合并（不同区域合并 / 同区域冲突 / 基线过期 / 已包含本次替换）、
 * 等锁期间被改或被删时的保守处置。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EditFileTool } from '../../src/kernel/adapters/tool/fs/editFileTool.ts';
import { FileContentLedger } from '../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: 'edit', arguments: args });

const ORIGINAL = 'alpha\nbravo\ncharlie\n';

const exists = async (path: string): Promise<boolean> =>
  readFile(path, 'utf8').then(
    () => true,
    () => false,
  );

/** 在临时工作区内放一个三行文本文件执行，并在收尾时清掉协调器缓存。 */
const withTemp = async <T>(fn: (dir: string, file: string) => Promise<T>, content = ORIGINAL): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-edit-'));
  try {
    await writeFile(join(dir, 'a.txt'), content, 'utf8');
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

/**
 * 在 edit 持有写锁、执行替换之前介入（模拟等锁期间的外部改动或删除）。只作用于本工作区的
 * 协调器缓存实例，结束后还原。
 */
const withIntervention = async <T>(root: string, intervene: () => Promise<void>, fn: () => Promise<T>): Promise<T> => {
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

test('⓪ 工具定义：名称 edit，必填 path / old_string / new_string', () => {
  const definition = new EditFileTool(process.cwd()).definition;
  assert.equal(definition.name, 'edit');
  assert.deepEqual(definition.parameters.required, ['path', 'old_string', 'new_string']);
});

test('① 唯一命中：改写成功、生成 .bak、账本记住新基线', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c1', { path: 'a.txt', old_string: 'bravo', new_string: 'BRAVO' }), ctxOf(dir));
    assert.deepEqual(result, {
      callId: 'c1',
      ok: true,
      writeEvidence: [FileContentLedger.change('a.txt', ORIGINAL, 'alpha\nBRAVO\ncharlie\n', { backupDigest: FileContentLedger.hashOf(ORIGINAL) })],
      output: '已替换 1 处（首次命中在第 2 行）: a.txt\n替换后片段：\nBRAVO',
    });
    assert.equal(await readFile(file, 'utf8'), 'alpha\nBRAVO\ncharlie\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), ORIGINAL);
    assert.equal(WorkspaceFileCoordinator.of(dir).ledger.changedSince(file, 'alpha\nBRAVO\ncharlie\n', 's1'), false);
  });
});

test('② 多处命中：未指定 replace_all 则拒绝并给出行动建议；文件不变、不生成 .bak', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf('c', { path: 'a.txt', old_string: 'l', new_string: 'X' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.error,
      'a.txt: old_string 在文件中出现 2 次，无法确定要改哪一处：' +
        '请在 old_string 中带上相邻的上下文（前后各一到两行）使其唯一，或显式设置 replace_all=true 表示全部替换。',
    );
    assert.equal(await readFile(file, 'utf8'), ORIGINAL);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('③ replace_all：全部替换并按批量回报', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'l', new_string: 'X', replace_all: true }), ctxOf(dir));
    assert.equal(result.output, '已批量替换 2 处（首次命中在第 1 行）: a.txt\n替换后片段：\nX');
    assert.equal(await readFile(file, 'utf8'), 'aXpha\nbravo\ncharXie\n');
  });
});

test('④ 未找到：两级模糊都未命中 / 禁用模糊时要求逐字符精确；文件不变', async () => {
  await withTemp(async (dir, file) => {
    const tool = new EditFileTool(dir);
    const missing = await tool.handle(callOf('c1', { path: 'a.txt', old_string: 'zulu', new_string: 'X' }), ctxOf(dir));
    assert.equal(missing.error, 'a.txt: 未找到 old_string（已尝试空白折叠与行号前缀剥离两级模糊匹配）。请用 read_file 复核目标片段的确切内容后重试。');

    const strict = await tool.handle(callOf('c2', { path: 'a.txt', old_string: 'alpha   bravo', new_string: 'X', fuzzy: false }), ctxOf(dir));
    assert.equal(strict.error, 'a.txt: 未找到 old_string（已禁用模糊匹配，要求逐字符精确命中）');
    assert.equal(await readFile(file, 'utf8'), ORIGINAL);
  });
});

test('⑤ 模糊匹配：空白折叠、行号前缀剥离，各自如实标注', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c1', { path: 'a.txt', old_string: 'alpha   bravo', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.output, '已替换 1 处（首次命中在第 1 行）: a.txt［空白折叠匹配］\n命中原文：\nalpha\nbravo\n替换后片段：\nX');
    assert.equal(await readFile(file, 'utf8'), 'X\ncharlie\n');
  });

  // 另起一个工作区：上一步成功写入留下的会话基线会把「磁盘被外部改回原文」判成陈旧读。
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c2', { path: 'a.txt', old_string: '1: alpha\n2: bravo', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.output, '已替换 1 处（首次命中在第 1 行）: a.txt［行号前缀剥离匹配］\n命中原文：\nalpha\nbravo\n替换后片段：\nX');
    assert.equal(await readFile(file, 'utf8'), 'X\ncharlie\n');
  });
});

test('⑥ new_string 与 old_string 等价：如实回报无变化，不写盘', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'bravo', new_string: 'bravo' }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(
      result.output,
      '无变化: a.txt 替换后内容与原文件逐字节相同（new_string 与 old_string 等价），未写盘。若本意是修改，请检查 new_string 是否真的不同。',
    );
    assert.equal(await readFile(file, 'utf8'), ORIGINAL);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑦ 删除片段与长预览：删除有显式提示，预览超过 6 行附总行数', async () => {
  await withTemp(async (dir, file) => {
    const tool = new EditFileTool(dir);
    const removed = await tool.handle(callOf('c1', { path: 'a.txt', old_string: 'bravo', new_string: '' }), ctxOf(dir));
    assert.equal(removed.output, '已替换 1 处（首次命中在第 2 行）: a.txt\n替换后片段：\n（已删除该片段）');
    assert.equal(await readFile(file, 'utf8'), 'alpha\n\ncharlie\n');

    const eight = ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n');
    const long = await tool.handle(callOf('c2', { path: 'a.txt', old_string: 'charlie', new_string: eight }), ctxOf(dir));
    assert.equal(long.output, '已替换 1 处（首次命中在第 3 行）: a.txt\n替换后片段：\n1\n2\n3\n4\n5\n6\n… （共 8 行）');
  });
});

test('⑧ 参数与路径纪律：空 old_string、文件不存在、路径越界', async () => {
  await withTemp(async (dir) => {
    const tool = new EditFileTool(dir);
    const empty = await tool.handle(callOf('c1', { path: 'a.txt', old_string: '', new_string: 'X' }), ctxOf(dir));
    assert.equal(empty.error, 'a.txt: old_string 不能为空（如需整文件覆盖请改用 write_file）');

    const missing = await tool.handle(callOf('c2', { path: 'missing.txt', old_string: 'a', new_string: 'X' }), ctxOf(dir));
    assert.equal(missing.error, 'missing.txt 不存在或不可读（edit 只改已存在的文件；新建请用 write_file）');
    assert.equal(await exists(join(dir, 'missing.txt')), false);

    const outside = await tool.handle(callOf('c3', { path: '../escape.txt', old_string: 'a', new_string: 'X' }), ctxOf(dir));
    assert.equal(outside.error, `路径越界: "../escape.txt" 不在工作区内。工作区根目录为 ${dir}，请改用相对此根目录的路径。`);
  });
});

test('⑨ 读不到不等于新建：目标是目录时按原始读取错误失败', async () => {
  await withTemp(async (dir) => {
    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'sub', old_string: 'a', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.callId, 'c');
    assert.equal(result.ok, false);
    assert.ok(typeof result.error === 'string' && result.error !== '');
    assert.ok(!result.error?.includes('不存在或不可读'), '目录读取失败不得被伪装成「文件不存在」');
    assert.ok(!result.error?.includes('write_file'), '目录读取失败不得把模型引向「新建文件」');
  });
});

test('⑩ CRLF 文件：插入文本的行尾跟随原文', async () => {
  await withTemp(async (dir, file) => {
    await writeFile(file, 'a\r\nb\r\n', 'utf8');
    await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'b', new_string: 'x\ny' }), ctxOf(dir));
    assert.equal(await readFile(file, 'utf8'), 'a\r\nx\r\ny\r\n');
  });
});

test('⑪ 会话基线三方合并：不同区域自动合并并保留对方改动', async () => {
  await withTemp(async (dir, file) => {
    const base = 'L1\nL2\nL3\nL4\n';
    const external = 'L1\nL2\nL3\nL4-external\n';
    await writeFile(file, base, 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, base, 's1');
    await writeFile(file, external, 'utf8');

    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'L1', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(result.output, '［自动合并：文件在等锁期间被其他会话改动，锚点未被触碰］\n已替换 1 处（首次命中在第 1 行）: a.txt\n替换后片段：\nX');
    assert.equal(await readFile(file, 'utf8'), 'X\nL2\nL3\nL4-external\n');
    assert.equal(await readFile(`${file}.bak`, 'utf8'), external);
  });
});

test('⑫ 会话基线三方合并：双方改到同一字符区间 ⇒ 冲突，不写盘', async () => {
  await withTemp(async (dir, file) => {
    const external = 'L9\nL2\nL3\n';
    await writeFile(file, 'L1\nL2\nL3\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'L1\nL2\nL3\n', 's1');
    await writeFile(file, external, 'utf8');

    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'L1', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /^未改写 a\.txt：与另一会话的改动\*\*在同一区域冲突\*\*（第 1-1 行（我方 X｜对方 L9/);
    assert.equal(await readFile(file, 'utf8'), external);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑫b 会话基线三方合并：同一行内字符区间不相交 ⇒ 字符级合并（现行口径，与 Rust 侧逐字节对照）', async () => {
  await withTemp(async (dir, file) => {
    const base = 'foo(alpha, bravo)\n';
    const external = 'foo(alpha, bravo-charlie)\n';
    await writeFile(file, base, 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, base, 's1');
    await writeFile(file, external, 'utf8');

    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'alpha', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(result.output, '［自动合并：文件在等锁期间被其他会话改动，锚点未被触碰］\n已替换 1 处（首次命中在第 1 行）: a.txt\n替换后片段：\nX');
    assert.equal(await readFile(file, 'utf8'), 'foo(X, bravo-charlie)\n');
  });
});

test('⑬ 磁盘现状已包含本次替换：如实回报无变化', async () => {
  await withTemp(async (dir, file) => {
    await writeFile(file, 'X\nL2\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'L1\nL2\n', 's1');

    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'L1', new_string: 'X' }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(result.output, '无变化: a.txt 磁盘现状已包含本次替换（其他会话无重叠修改），未写盘。');
  });
});

test('⑭ 基线路径上的替换失败：磁盘背离基线 ⇒ 按基线拒绝；未背离 ⇒ 普通未找到', async () => {
  await withTemp(async (dir, file) => {
    await writeFile(file, 'external\nrest\n', 'utf8');
    WorkspaceFileCoordinator.of(dir).ledger.remember(file, 'base-line\nrest\n', 's1');
    const tool = new EditFileTool(dir);

    const stale = await tool.handle(callOf('c1', { path: 'a.txt', old_string: 'neither', new_string: 'X' }), ctxOf(dir));
    assert.match(stale.error ?? '', /^a\.txt 自上次读取后已被本工具链之外改动（你的基线 /);
    assert.equal(await readFile(file, 'utf8'), 'external\nrest\n');

    await writeFile(file, 'base-line\nrest\n', 'utf8');
    const plain = await tool.handle(callOf('c2', { path: 'a.txt', old_string: 'neither', new_string: 'X' }), ctxOf(dir));
    assert.equal(plain.error, 'a.txt: 未找到 old_string（已尝试空白折叠与行号前缀剥离两级模糊匹配）。请用 read_file 复核目标片段的确切内容后重试。');
  });
});

test('⑮ 无基线时等锁期间被改：锚点失效 ⇒ 拒绝并说明；锚点完好 ⇒ 照常替换并标注', async () => {
  await withTemp(async (dir, file) => {
    await withIntervention(dir, async () => writeFile(file, 'one\nthree\n', 'utf8'), async () => {
      const result = await new EditFileTool(dir).handle(callOf('c1', { path: 'a.txt', old_string: 'two', new_string: 'TWO' }), ctxOf(dir));
      assert.equal(result.ok, false);
      assert.match(result.error ?? '', /^未改写 a\.txt：等待写锁期间被其他会话\/进程修改（.+），且本次替换锚点已不再唯一命中（未找到 old_string/);
      assert.equal(await readFile(file, 'utf8'), 'one\nthree\n');
    });
  }, 'one\ntwo\nthree\n');

  await withTemp(async (dir, file) => {
    await writeFile(file, 'one\ntwo\nthree\n', 'utf8');
    await withIntervention(dir, async () => writeFile(file, 'one\ntwo\nthree\nfour\n', 'utf8'), async () => {
      const result = await new EditFileTool(dir).handle(callOf('c1', { path: 'a.txt', old_string: 'two', new_string: 'TWO' }), ctxOf(dir));
      assert.equal(result.output, '［自动合并：文件在等锁期间被其他会话改动，锚点未被触碰］\n已替换 1 处（首次命中在第 2 行）: a.txt\n替换后片段：\nTWO');
      assert.equal(await readFile(file, 'utf8'), 'one\nTWO\nthree\nfour\n');
    });
  });
});

test('⑯ 等锁期间文件被删除：明确失败，不重建文件', async () => {
  await withTemp(async (dir, file) => {
    await withIntervention(dir, async () => rm(file), async () => {
      const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'bravo', new_string: 'X' }), ctxOf(dir));
      assert.deepEqual(result, { callId: 'c', ok: false, error: 'a.txt 已不存在（edit 只改已存在的文件）' });
    });
    assert.equal(await exists(file), false);
  });
});

test('⑰ 已中止的信号：拿锁前即失败，不写任何文件', async () => {
  await withTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(callOf('c', { path: 'a.txt', old_string: 'bravo', new_string: 'X' }), { ...ctxOf(dir), signal: AbortSignal.abort() });
    assert.equal(result.ok, false);
    assert.equal(await readFile(file, 'utf8'), ORIGINAL);
    assert.equal(await exists(`${file}.bak`), false);
  });
});

test('⑱ 子智能体上下文根优先；显式注入的账本参与三方合并', async () => {
  await withTemp(async (configured) => {
    await withTemp(async (isolated, file) => {
      const base = 'L1\nL2\nL3\nL4\n';
      const external = 'L1\nL2\nL3\nL4-external\n';
      await writeFile(file, base, 'utf8');
      const custom = new FileContentLedger();
      custom.remember(file, base, 'sub-1');
      await writeFile(file, external, 'utf8');

      const result = await new EditFileTool(configured, custom).handle(callOf('c', { path: 'a.txt', old_string: 'L1', new_string: 'X' }), ctxOf(isolated, 'sub-1'));
      assert.equal(result.ok, true);
      assert.equal(await readFile(file, 'utf8'), 'X\nL2\nL3\nL4-external\n');
      assert.equal(custom.changedSince(file, 'X\nL2\nL3\nL4-external\n', 'sub-1'), false);
      assert.equal(WorkspaceFileCoordinator.of(isolated).ledger.baselineOf(file, 'sub-1'), undefined);
    });
  });
});
