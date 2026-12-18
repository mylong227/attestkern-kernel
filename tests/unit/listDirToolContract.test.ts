/**
 * list_dir 工具契约判据（真目录）。
 *
 * 钉住的行为：`[d]` / `[f]` 前缀的条目清单、缺省根目录、子目录路径（容忍尾斜杠与反斜杠）、
 * 路径越界与目录不存在的可读文案、指向文件时的原始错误、空目录、子智能体上下文根优先。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ListDirTool } from '../../src/kernel/adapters/tool/fs/listDirTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string): ToolContext => ({ sessionId: 's1', workspaceRoot: root });

const callOf = (id: string, path?: string): ToolCall => ({
  id,
  name: 'list_dir',
  arguments: path === undefined ? {} : { path },
});

const rootListing = ['[f] .hidden', '[d] empty', '[f] file.txt', '[d] sub'].join('\n');

const withTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-ls-'));
  try {
    await writeFile(join(dir, 'file.txt'), 'x\n', 'utf8');
    await mkdir(join(dir, 'sub'));
    await writeFile(join(dir, 'sub', 'inner.txt'), 'y\n', 'utf8');
    await writeFile(join(dir, '.hidden'), 'h\n', 'utf8');
    await mkdir(join(dir, 'empty'));
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('⓪ 工具定义：名称 list_dir，path 可选', () => {
  const definition = new ListDirTool(process.cwd()).definition;
  assert.equal(definition.name, 'list_dir');
  assert.deepEqual(Object.keys(definition.parameters.properties ?? {}), ['path']);
  assert.deepEqual(definition.parameters.required, undefined);
});

test('① 缺省根目录：列出直接条目（目录标 [d]、文件标 [f]，含隐藏项，不递归）', async () => {
  await withTemp(async (dir) => {
    const result = await new ListDirTool(dir).handle(callOf('c'), ctxOf(dir));
    assert.equal(result.callId, 'c');
    assert.equal(result.ok, true);
    assert.equal(result.output, rootListing);
  });
});

test('按文件名的 UTF-16 码元排序，跨越基本平面时也不按文件类型分组', async () => {
  await withTemp(async (dir) => {
    await mkdir(join(dir, 'empty', '\uE000'));
    await writeFile(join(dir, 'empty', '\u{10000}'), '');
    const result = await new ListDirTool(dir).handle(callOf('c', 'empty'), ctxOf(dir));
    assert.equal(result.output, '[f] \u{10000}\n[d] \uE000');
  });
});

test('② 子目录：path 指向子目录（容忍尾斜杠与反斜杠）；空目录返回空串', async () => {
  await withTemp(async (dir) => {
    const tool = new ListDirTool(dir);
    // `sub\` 的反斜杠尾部只有 win32 的 path.resolve 会剥掉（POSIX 上 `sub\` 是合法文件名，
    // 列不到 sub 目录）。两种形态都在各自平台上钉住：win32 四条全绿；POSIX 跳过反斜杠形态。
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['c1', 'sub'],
      ['c2', 'sub/'],
      ...(process.platform === 'win32' ? ([['c3', 'sub\\']] as const) : []),
      ['c4', './sub'],
    ];
    for (const [id, path] of cases) {
      const result = await tool.handle(callOf(id, path), ctxOf(dir));
      assert.deepEqual(result, { callId: id, ok: true, output: '[f] inner.txt' }, path);
    }
    assert.deepEqual(await tool.handle(callOf('c5', 'empty'), ctxOf(dir)), { callId: 'c5', ok: true, output: '' });
  });
});

test('③ 路径越界：词法越界与工作区外的绝对路径都拒绝', async () => {
  await withTemp(async (dir) => {
    const tool = new ListDirTool(dir);
    assert.deepEqual(await tool.handle(callOf('c1', '../outside'), ctxOf(dir)), {
      callId: 'c1',
      ok: false,
      error: '路径越界: ../outside',
    });
    const absolute = join(dir, '..', 'attestkern-ls-elsewhere');
    assert.deepEqual(await tool.handle(callOf('c2', absolute), ctxOf(dir)), {
      callId: 'c2',
      ok: false,
      error: `路径越界: ${absolute}`,
    });
  });
});

test('④ 目录不存在：可读文案带工作区根与下一步建议', async () => {
  await withTemp(async (dir) => {
    const result = await new ListDirTool(dir).handle(callOf('c', 'missing'), ctxOf(dir));
    assert.equal(result.callId, 'c');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'not-found', '目录不存在必须带机读码，供失败自纠');
    assert.equal(
      result.error,
      `目录不存在: missing（工作区根：${dir}）。` +
        '可用 list_dir 查看上级目录，或用 glob 按路径查找；注意大小写与路径分隔符。',
    );
  });
});

test('⑤ path 指向文件：读取失败按原始错误回报，不伪装成「目录不存在」', async () => {
  await withTemp(async (dir) => {
    const result = await new ListDirTool(dir).handle(callOf('c', 'file.txt'), ctxOf(dir));
    assert.equal(result.callId, 'c');
    assert.equal(result.ok, false);
    assert.ok(typeof result.error === 'string' && result.error !== '');
    assert.ok(!(result.error ?? '').startsWith('目录不存在'));
  });
});

test('⑥ 子智能体上下文根优先：写入 context.workspaceRoot 指向的工作树', async () => {
  await withTemp(async (configured) => {
    await withTemp(async (isolated) => {
      const result = await new ListDirTool(configured).handle(callOf('c'), ctxOf(isolated));
      assert.equal(result.ok, true);
      assert.equal(result.output, rootListing);
    });
  });
});
