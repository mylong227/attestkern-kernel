/**
 * read_file 工具契约判据（真文件、真读锁）。
 *
 * 钉住的行为：带行号的定点读取与定位脚注（读全 / 截断 / 空文件）、offset 与 limit 的钳制、
 * 字节预算截断（绝不静默）、路径纪律与不存在 / 无权限 / 非常规文件 / 二进制 / 超上限的可行动文案、
 * 「读到什么就记什么」的会话基线（写类工具的冲突检测以此为准）、取消信号。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadFileTool } from '../../src/kernel/adapters/tool/fs/readFileTool.ts';
import { FileContentLedger } from '../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import { FileLineWindow } from '../../src/kernel/adapters/tool/fs/fileLineWindow.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string, sessionId = 's1'): ToolContext => ({ sessionId, workspaceRoot: root });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: 'read_file', arguments: args });

/** 十行正文；末尾换行在「按 `\n` 拆行」口径下再贡献一个空行（共 11 行）。 */
const LINES = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10'];
const CONTENT = `${LINES.join('\n')}\n`;

/** 带行号的窗口正文（宽度按窗口内最大行号右对齐）+ 定位脚注。 */
const windowed = (relative: string, first: number, shown: readonly string[], total: number, more = ''): string => {
  const width = String(first + shown.length - 1).length;
  const body = shown.map((line, index) => `${String(first + index).padStart(width)}→${line}`).join('\n');
  return `${body}\n[${relative} 共 ${String(total)} 行；本次返回 ${String(first)}-${String(first + shown.length - 1)}${more}]`;
};

const ALL = [...LINES, ''];

/** 在临时工作区内放一个十行文本文件执行，并在收尾时清掉协调器缓存。 */
const withTemp = async <T>(fn: (dir: string, file: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-read-'));
  try {
    await writeFile(join(dir, 'a.txt'), CONTENT, 'utf8');
    await mkdir(join(dir, 'sub'));
    return await fn(dir, join(dir, 'a.txt'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

test('⓪ 工具定义：名称 read_file，必填 path，可选 offset / limit / numbered', () => {
  const definition = new ReadFileTool().definition;
  assert.equal(definition.name, 'read_file');
  assert.deepEqual(Object.keys(definition.parameters.properties ?? {}), ['path', 'offset', 'limit', 'numbered']);
  assert.deepEqual(definition.parameters.required, ['path']);
});

test('① 整文件读取：带行号，末尾附定位脚注（让模型知道是否读全）', async () => {
  await withTemp(async (dir) => {
    const result = await new ReadFileTool().handle(callOf('c', { path: 'a.txt' }), ctxOf(dir));
    assert.deepEqual(result, { callId: 'c', ok: true, output: windowed('a.txt', 1, ALL, ALL.length) });
  });
});

test('② 定点读取：offset + limit；未读全时脚注如实报「还有 N 行未返回」', async () => {
  await withTemp(async (dir) => {
    const tool = new ReadFileTool();
    assert.equal((await tool.handle(callOf('c1', { path: 'a.txt', offset: 3, limit: 2 }), ctxOf(dir))).output, windowed('a.txt', 3, ['L3', 'L4'], 11, '；还有 7 行未返回'));
    // 读到最后一行 ⇒ 读全，没有「未返回」。
    assert.equal((await tool.handle(callOf('c2', { path: 'a.txt', offset: 9, limit: 5 }), ctxOf(dir))).output, windowed('a.txt', 9, ['L9', 'L10', ''], 11));
  });
});

test('③ numbered=false：返回不带行号的原文；offset / limit 非法值被钳制', async () => {
  await withTemp(async (dir) => {
    const tool = new ReadFileTool();
    assert.equal((await tool.handle(callOf('c1', { path: 'a.txt', offset: 2, limit: 3, numbered: false }), ctxOf(dir))).output, `L2\nL3\nL4\n[a.txt 共 11 行；本次返回 2-4；还有 7 行未返回]`);
    // offset ≤ 0 或非整数：从第 1 行起；limit ≤ 0：至少 1 行。
    for (const [id, args] of [['c2', { offset: 0 }], ['c3', { offset: -5 }], ['c4', { offset: 1.9 }]] as const) {
      const result = await tool.handle(callOf(id, { path: 'a.txt', limit: 1, ...args }), ctxOf(dir));
      assert.equal(result.output, windowed('a.txt', 1, ['L1'], 11, '；还有 10 行未返回'), id);
    }
    assert.equal((await tool.handle(callOf('c5', { path: 'a.txt', limit: 0 }), ctxOf(dir))).output, windowed('a.txt', 1, ['L1'], 11, '；还有 10 行未返回'));
    // limit 超上限：钳到 MAX_LINES；非数字：回落默认行数（十行文件都读全）。
    for (const [id, limit] of [['c6', 10_000_000], ['c7', 'abc'], ['c8', null]] as const) {
      const result = await tool.handle(callOf(id, { path: 'a.txt', limit }), ctxOf(dir));
      assert.equal(result.output, windowed('a.txt', 1, ALL, ALL.length), id);
    }
  });
});

test('④ 越过文件末尾：明确失败并告知总行数；空文件不谈越界', async () => {
  await withTemp(async (dir) => {
    const tool = new ReadFileTool();
    assert.deepEqual(await tool.handle(callOf('c1', { path: 'a.txt', offset: 50 }), ctxOf(dir)), {
      callId: 'c1',
      ok: false,
      error: 'offset=50 已越过文件末尾（a.txt 共 11 行）',
    });
    await writeFile(join(dir, 'empty.txt'), '', 'utf8');
    assert.deepEqual(await tool.handle(callOf('c2', { path: 'empty.txt' }), ctxOf(dir)), {
      callId: 'c2',
      ok: true,
      output: '[empty.txt 是空文件（共 0 行）]',
    });
  });
});

test('⑤ 字节预算：单行超预算按码点裁剪并显式标记，绝不静默截断', async () => {
  await withTemp(async (dir) => {
    const budget = FileLineWindow.MAX_WINDOW_BYTES;
    await writeFile(join(dir, 'wide.txt'), `${'x'.repeat(budget)}尾`, 'utf8');
    const wide = await new ReadFileTool().handle(callOf('c1', { path: 'wide.txt' }), ctxOf(dir));
    assert.equal(wide.ok, true);
    assert.equal((wide.output ?? '').length > budget, true);
    assert.ok(wide.output?.includes('…[本行已截断]'));
    // 页脚只数「整行未返回」的行：单行文件被字节截断时不再写「还有 0 行未返回」；
    // 截断标记点明是第几行只返回了开头一段，而不是「已返回 1/1 行」。被裁的那一半按行分页
    // 取不回来（offset 只能翻到下一整行），所以此时不给 offset 提示，指给 grep / shell。
    const head = '\n…[窗口因字节预算（512 KiB）截断，';
    assert.ok(wide.output?.endsWith(
      `${head}第 1 行超预算，只返回了它的开头一段（本行未完）；该行剩余部分无法按行返回，请用 grep 定位或用 shell 截取]\n[wide.txt 共 1 行；本次返回 1-1]`,
    ), wide.output?.slice(-200));

    // 多行文件的首行自身超预算：首行只返回开头一段，其后的行如实计入「未返回」，并给出下一整行的 offset。
    await writeFile(join(dir, 'wide-first.txt'), `${'z'.repeat(budget)}尾\nL2\nL3`, 'utf8');
    const wideFirst = await new ReadFileTool().handle(callOf('c3', { path: 'wide-first.txt' }), ctxOf(dir));
    assert.ok(wideFirst.output?.endsWith(
      `${head}第 1 行超预算，只返回了它的开头一段（本行未完），其后还有 2 行未返回，可用 offset=2 继续分页；` +
      '该行剩余部分无法按行返回，请用 grep 定位或用 shell 截取]\n[wide-first.txt 共 3 行；本次返回 1-1；还有 2 行未返回]',
    ), wideFirst.output?.slice(-260));

    // 被裁的不是首行：行号与下一整行的 offset 都跟着请求的 offset 走。
    await writeFile(join(dir, 'wide-second.txt'), `L1\n${'w'.repeat(budget)}尾\nL3`, 'utf8');
    const wideSecond = await new ReadFileTool().handle(callOf('c4', { path: 'wide-second.txt', offset: 2 }), ctxOf(dir));
    assert.ok(wideSecond.output?.startsWith('2→w'));
    assert.ok(wideSecond.output?.endsWith(
      `${head}第 2 行超预算，只返回了它的开头一段（本行未完），其后还有 1 行未返回，可用 offset=3 继续分页；` +
      '该行剩余部分无法按行返回，请用 grep 定位或用 shell 截取]\n[wide-second.txt 共 3 行；本次返回 2-2；还有 1 行未返回]',
    ), wideSecond.output?.slice(-260));

    // 关掉行号：正文不带行号前缀，标记不变。
    const plain = await new ReadFileTool().handle(callOf('c5', { path: 'wide-first.txt', numbered: false }), ctxOf(dir));
    assert.ok(plain.output?.startsWith('z'));
    assert.ok(plain.output?.includes(`${head}第 1 行超预算，只返回了它的开头一段（本行未完），其后还有 2 行未返回，可用 offset=2 继续分页；`));

    // 恰好等于预算的单行：一个字节都没少，不算截断——不挂截断标记。
    await writeFile(join(dir, 'exact.txt'), 'x'.repeat(budget), 'utf8');
    const exact = await new ReadFileTool().handle(callOf('c6', { path: 'exact.txt' }), ctxOf(dir));
    assert.ok(exact.output?.endsWith('\n[exact.txt 共 1 行；本次返回 1-1]'));
    assert.equal(exact.output?.includes('窗口因字节预算'), false, '读全了就不许说截断');
    assert.equal((exact.output ?? '').length, '1→'.length + budget + '\n[exact.txt 共 1 行；本次返回 1-1]'.length);

    // 多行文件在预算处停行（每行 64 KiB + 换行，预算 512 KiB ⇒ 7 行）：后面的行留到下一次分页。
    const chunk = 'y'.repeat(64 * 1024);
    await writeFile(join(dir, 'many.txt'), Array.from({ length: 20 }, () => chunk).join('\n'), 'utf8');
    const many = await new ReadFileTool().handle(callOf('c2', { path: 'many.txt' }), ctxOf(dir));
    assert.ok(many.output?.endsWith('\n…[窗口因字节预算（512 KiB）截断，已返回 7/20 行；请用 offset 继续分页或用 grep 定位]\n[many.txt 共 20 行；本次返回 1-7；还有 13 行未返回]'), many.output?.slice(-300));

    // 请求本身只读 10 行：标记的分母是请求的 10 行，页脚的「还有」仍是文件级的 13 行。
    const limited = await new ReadFileTool().handle(callOf('c7', { path: 'many.txt', limit: 10 }), ctxOf(dir));
    assert.ok(limited.output?.endsWith('\n…[窗口因字节预算（512 KiB）截断，已返回 7/10 行；请用 offset 继续分页或用 grep 定位]\n[many.txt 共 20 行；本次返回 1-7；还有 13 行未返回]'), limited.output?.slice(-300));
  });
});

test('⑥ 读取上限：超过 64 MiB 的文件在读入内存之前就被拒绝', async () => {
  await withTemp(async (dir) => {
    // 稀疏文件：只设置文件长度，不真正写满磁盘。
    const huge = join(dir, 'huge.log');
    await writeFile(huge, '', 'utf8');
    await truncate(huge, 65 * 1024 * 1024);
    const result = await new ReadFileTool().handle(callOf('c', { path: 'huge.log' }), ctxOf(dir));
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error:
        '文件过大: huge.log 共 65 MiB，超过读取上限 64 MiB。' +
        '请改用 grep 定位关键内容，或用 shell（如 head/dd/split）按需取片段。',
    });
  });
});

test('⑦ 非常规文件 / 二进制 / 不存在：各自给出下一步该用什么工具', async () => {
  await withTemp(async (dir) => {
    const tool = new ReadFileTool();
    assert.deepEqual(await tool.handle(callOf('c1', { path: 'sub' }), ctxOf(dir)), {
      callId: 'c1',
      ok: false,
      error: '不是常规文件: sub（目录/设备等请用 list_dir / shell）',
    });

    await writeFile(join(dir, 'bin.dat'), Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x02]));
    assert.deepEqual(await tool.handle(callOf('c2', { path: 'bin.dat' }), ctxOf(dir)), {
      callId: 'c2',
      ok: false,
      error: '疑似二进制文件: bin.dat（前 8 KiB 含 NUL 字节）。图片请用 view_image；确需查看内容请用 shell（如 file/hexdump/strings）。',
    });

    assert.deepEqual(await tool.handle(callOf('c3', { path: 'missing.txt' }), ctxOf(dir)), {
      callId: 'c3',
      ok: false,
      errorCode: 'not-found',
      error:
        '文件不存在: missing.txt（工作区内没有这个文件）。' +
        '可用 list_dir 或 glob 确认实际文件名（注意大小写与扩展名）；若是新文件请先用 write_file 创建。',
    });
  });
});

test('⑧ 路径纪律：越界拒绝', async () => {
  await withTemp(async (dir) => {
    const result = await new ReadFileTool().handle(callOf('c', { path: '../secret.txt' }), ctxOf(dir));
    assert.deepEqual(result, {
      callId: 'c',
      ok: false,
      error: `路径越界: "../secret.txt" 不在工作区内。工作区根目录为 ${dir}，请改用相对此根目录的路径。`,
    });
  });
});

test('⑧-b ctx.workspaceRoot 为空串时回落装配期根（不得退化成 process.cwd()；2026-12-12 CR4）', async () => {
  await withTemp(async (dir) => {
    // 空串是本仓支持的宿主形态（ToolWorkspaceRoot：为空时回落装配根）。
    const tool = new ReadFileTool(undefined, dir);
    const emptyCtx: ToolContext = { sessionId: 's1', workspaceRoot: '' };
    const read = await tool.handle(callOf('c1', { path: 'a.txt' }), emptyCtx);
    assert.equal(read.ok, true, read.error);
    const escaped = await tool.handle(callOf('c2', { path: '../secret.txt' }), emptyCtx);
    assert.equal(escaped.ok, false);
    assert.match(escaped.error ?? '', /路径越界/u);
    assert.ok((escaped.error ?? '').includes(dir), '错误文本必须给出真实工作区根');
  });
});

// Windows 上 chmod 不改变属主的读权限，这条判据只在 POSIX 上有意义。
test.skipIf(process.platform === 'win32')('⑨ 无权限：转成可行动的人话（不是裸透传系统错误）', async () => {
  await withTemp(async (dir) => {
    const locked = join(dir, 'secret.txt');
    await writeFile(locked, 'top secret', 'utf8');
    await chmod(locked, 0o000);
    try {
      const result = await new ReadFileTool().handle(callOf('c', { path: 'secret.txt' }), ctxOf(dir));
      assert.deepEqual(result, {
        callId: 'c',
        ok: false,
        error: '无权限读取: secret.txt（操作系统拒绝访问）。可尝试用 shell 确认文件属性。',
      });
    } finally {
      await chmod(locked, 0o600);
    }
  });
});

test('⑩ 会话基线：读到什么就记什么（按会话隔离），显式注入的账本同样生效', async () => {
  await withTemp(async (dir, file) => {
    const coordinator = WorkspaceFileCoordinator.of(dir);
    await new ReadFileTool().handle(callOf('c1', { path: 'a.txt' }), ctxOf(dir, 's1'));
    assert.equal(coordinator.ledger.baselineTextOf(file, 's1'), CONTENT);
    assert.equal(coordinator.ledger.baselineOf(file, 's1'), FileContentLedger.hashOf(CONTENT));
    assert.equal(coordinator.ledger.changedSince(file, CONTENT, 's1'), false);
    // 读不会推进全局版本：别的会话没有被「代读」。
    assert.equal(coordinator.ledger.baselineTextOf(file, 's2'), undefined);

    // 只读了一个窗口，基线仍是整份文件（写类工具按全文做三方合并）。
    const custom = new FileContentLedger();
    await new ReadFileTool(custom).handle(callOf('c2', { path: 'a.txt', offset: 5, limit: 1 }), ctxOf(dir, 's9'));
    assert.equal(custom.baselineTextOf(file, 's9'), CONTENT);
  });
});

test('⑪ 会话已取消：等读锁即被拒，不读任何内容', async () => {
  await withTemp(async (dir) => {
    const result = await new ReadFileTool().handle(callOf('c', { path: 'a.txt' }), { ...ctxOf(dir), signal: AbortSignal.abort() });
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /已取消/);
    assert.equal(WorkspaceFileCoordinator.of(dir).ledger.baselineTextOf(join(dir, 'a.txt'), 's1'), undefined);
  });
});

test('⑫ 工作区内的绝对路径也可读；脚注原样回显调用方给的路径', async () => {
  await withTemp(async (dir, file) => {
    const result = await new ReadFileTool().handle(callOf('c', { path: file }), ctxOf(dir));
    assert.deepEqual(result, { callId: 'c', ok: true, output: windowed(file, 1, ALL, ALL.length) });
  });
});
