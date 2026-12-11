/**
 * glob 工具契约判据（真文件、真遍历）。
 *
 * 钉住的行为：通配符语义（不含 `/` 的模式按基名匹配、`**` 跨目录、`?`、`{a,b}`）、
 * 字典序与确定性输出、子目录限定后映射回工作区相对坐标、路径错误、返回上限与钳制、
 * 隐藏文件开关、忽略目录，以及「遍历被截断 + 零命中 ⇒ 结论降级为错误」的 fail-loud。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GlobTool } from '../../src/kernel/adapters/tool/fs/globTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string): ToolContext => ({ sessionId: 's1', workspaceRoot: root });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: 'glob', arguments: args });

/** 标准夹具：四个常规文件，外加一个隐藏文件和一个被忽略目录（node_modules）。 */
const seed = async (dir: string): Promise<void> => {
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8');
  await writeFile(join(dir, 'b.ts'), 'b\n', 'utf8');
  await mkdir(join(dir, 'sub', 'deep'), { recursive: true });
  await writeFile(join(dir, 'sub', 'c.txt'), 'c\n', 'utf8');
  await writeFile(join(dir, 'sub', 'deep', 'd.ts'), 'd\n', 'utf8');
  await writeFile(join(dir, '.hidden.txt'), 'hidden\n', 'utf8');
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(dir, 'node_modules', 'pkg', 'e.js'), 'e\n', 'utf8');
};

const withTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-glob-'));
  try {
    await seed(dir);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** 期望输出：`shown` 为实际列出的路径，`total` 为脚注里的命中总数（有显示上限时二者不同）。 */
const render = (shown: readonly string[], pattern: string, total = shown.length, ...notes: string[]): string =>
  `${shown.length > 0 ? `${shown.join('\n')}\n` : '（无命中）\n'}[glob: ${[`pattern=${pattern}`, `命中 ${String(total)} 个文件`, ...notes].join('；')}]`;

test('⓪ 工具定义：名称 glob，必填 pattern', () => {
  const definition = new GlobTool(process.cwd()).definition;
  assert.equal(definition.name, 'glob');
  assert.deepEqual(definition.parameters.required, ['pattern']);
});

test('① 空 pattern：失败且不遍历', async () => {
  await withTemp(async (dir) => {
    assert.deepEqual(await new GlobTool(dir).handle(callOf('c', { pattern: '' }), ctxOf(dir)), {
      callId: 'c',
      ok: false,
      error: 'pattern 不能为空',
    });
  });
});

test('② 通配符：不含 `/` 的模式按基名匹配任意深度；`**` 跨目录；`?` 与 `{a,b}`', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    const cases: readonly (readonly [string, string, readonly string[]])[] = [
      ['*.txt', '*.txt', ['a.txt', 'sub/c.txt']],
      ['**/*.ts', '**/*.ts', ['b.ts', 'sub/deep/d.ts']],
      ['?.txt', '?.txt', ['a.txt', 'sub/c.txt']],
      ['*.{txt,ts}', '*.{txt,ts}', ['a.txt', 'b.ts', 'sub/c.txt', 'sub/deep/d.ts']],
    ];
    for (const [id, pattern, expected] of cases) {
      const result = await tool.handle(callOf(id, { pattern }), ctxOf(dir));
      assert.deepEqual(result, { callId: id, ok: true, output: render(expected, pattern) }, pattern);
    }
  });
});

test('③ 无命中：显式回报；被忽略目录里的文件不出现', async () => {
  await withTemp(async (dir) => {
    const ignored = await new GlobTool(dir).handle(callOf('c1', { pattern: '*.js' }), ctxOf(dir));
    assert.equal(ignored.output, render([], '*.js'));

    const nothing = await new GlobTool(dir).handle(callOf('c2', { pattern: '*.nothing' }), ctxOf(dir));
    assert.equal(nothing.output, render([], '*.nothing'));
  });
});

test('④ 子目录限定：只遍历该子树，结果映射回工作区相对坐标', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    for (const [id, path] of [['c1', 'sub'], ['c2', 'sub/'], ['c3', 'sub\\'], ['c4', './sub']] as const) {
      const result = await tool.handle(callOf(id, { pattern: '*.ts', path }), ctxOf(dir));
      assert.equal(result.output, render(['sub/deep/d.ts'], '*.ts'), path);
    }

    // 带目录前缀的模式与子目录叠加：仍按工作区相对路径匹配。
    const prefixed = await tool.handle(callOf('c5', { pattern: 'sub/*.txt', path: 'sub' }), ctxOf(dir));
    assert.equal(prefixed.output, render(['sub/c.txt'], 'sub/*.txt'));

    for (const [id, path] of [['c6', '.'], ['c7', '   ']] as const) {
      const result = await tool.handle(callOf(id, { pattern: '*.txt', path }), ctxOf(dir));
      assert.equal(result.output, render(['a.txt', 'sub/c.txt'], '*.txt'), `path=${JSON.stringify(path)}`);
    }
  });
});

test('⑤ 路径错误：越界、不存在、指向文件而非目录', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    assert.deepEqual(await tool.handle(callOf('c1', { pattern: '*', path: '../outside' }), ctxOf(dir)), {
      callId: 'c1',
      ok: false,
      error: '路径越界: "../outside" 不在工作区内',
    });
    assert.deepEqual(await tool.handle(callOf('c2', { pattern: '*', path: 'missing' }), ctxOf(dir)), {
      callId: 'c2',
      ok: false,
      error: '路径不存在: missing',
    });
    assert.deepEqual(await tool.handle(callOf('c3', { pattern: '*', path: 'a.txt' }), ctxOf(dir)), {
      callId: 'c3',
      ok: false,
      error: '路径不存在: a.txt',
    });
  });
});

test('⑥ 返回上限：超出时只显示前 N 个并如实注明；max_results 钳制到 [1, 5000]', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    const all = ['a.txt', 'b.ts', 'sub/c.txt', 'sub/deep/d.ts'];
    const note = '仅显示前 2 个';
    for (const [id, maxResults] of [['c1', 2], ['c2', 2.9]] as const) {
      const result = await tool.handle(callOf(id, { pattern: '*', max_results: maxResults }), ctxOf(dir));
      assert.equal(result.output, render(all.slice(0, 2), '*', 4, note), `max_results=${String(maxResults)}`);
    }

    const zero = await tool.handle(callOf('c3', { pattern: '*', max_results: 0 }), ctxOf(dir));
    assert.equal(zero.output, render(all.slice(0, 1), '*', 4, '仅显示前 1 个'));

    // 非数字回落默认上限 200，四个文件全显示；超大值钳到 5000，同样全显示。
    for (const [id, maxResults] of [['c4', 'abc'], ['c5', 99999], ['c6', null]] as const) {
      const result = await tool.handle(callOf(id, { pattern: '*', max_results: maxResults }), ctxOf(dir));
      assert.equal(result.output, render(all, '*'), `max_results=${String(maxResults)}`);
    }
  });
});

test('⑦ 遍历被截断 + 零命中：「无命中」不可信，降级为错误；有命中时截断如实标注', async () => {
  await withTemp(async (dir) => {
    const failLoud = await new GlobTool(dir, 1).handle(callOf('c1', { pattern: '*.nothing' }), ctxOf(dir));
    assert.deepEqual(failLoud, {
      callId: 'c1',
      ok: false,
      error:
        '文件遍历在 1 个文件处被上限截断，未走完整个工作区 ⇒ 本次"0 命中"不可信。' +
        '请用更具体的目录/模式缩小范围（例如先 list_dir 确认路径）。',
    });

    const noted = await new GlobTool(dir, 1).handle(callOf('c2', { pattern: '*' }), ctxOf(dir));
    assert.equal(noted.ok, true);
    assert.match(noted.output ?? '', /^[^\n]+\n\[glob: pattern=\*；命中 1 个文件；文件遍历被上限截断\]$/);
  });
});

test('⑧ 隐藏文件：只有 include_hidden=true 才参与', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    const hidden = await tool.handle(callOf('c1', { pattern: '*.txt', include_hidden: true }), ctxOf(dir));
    assert.equal(hidden.output, render(['.hidden.txt', 'a.txt', 'sub/c.txt'], '*.txt'));

    for (const [id, flag] of [['c2', false], ['c3', 'yes'], ['c4', 1]] as const) {
      const result = await tool.handle(callOf(id, { pattern: '*.txt', include_hidden: flag }), ctxOf(dir));
      assert.equal(result.output, render(['a.txt', 'sub/c.txt'], '*.txt'), `include_hidden=${String(flag)}`);
    }
  });
});

test('⑨ 确定性：同一工作区两次调用逐字相同（字典序）', async () => {
  await withTemp(async (dir) => {
    const tool = new GlobTool(dir);
    const first = await tool.handle(callOf('c1', { pattern: '**/*' }), ctxOf(dir));
    const second = await tool.handle(callOf('c2', { pattern: '**/*' }), ctxOf(dir));
    assert.equal(first.output, second.output);
    assert.equal(first.output, render(['a.txt', 'b.ts', 'sub/c.txt', 'sub/deep/d.ts'], '**/*'));
  });
});

test('⑩ 工作区根：context.workspaceRoot 优先，空串回落到装配根', async () => {
  const other = await mkdtemp(join(tmpdir(), 'attestkern-glob-other-'));
  try {
    await withTemp(async (dir) => {
      const tool = new GlobTool(other);
      assert.equal((await tool.handle(callOf('c1', { pattern: '*.txt' }), ctxOf(dir))).output, render(['a.txt', 'sub/c.txt'], '*.txt'));
      assert.equal((await tool.handle(callOf('c2', { pattern: '*.txt' }), ctxOf(''))).output, render([], '*.txt'));
    });
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});
