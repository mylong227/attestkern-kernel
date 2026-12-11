/**
 * grep 工具契约判据（真文件、真遍历）。
 *
 * 钉住的行为：参数校验与正则安全筛查、开头的内联修饰符翻译、三种输出模式与上下文行、
 * 上限与钳制（截断必须显式回报）、范围解析（单文件 / 子目录 / 越界 / 不存在）、glob 过滤、
 * 二进制与超大文件跳过、忽略目录与隐藏文件、
 * 「遍历被截断 + 零候选 ⇒ 结论降级为错误」的 fail-loud。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GrepTool } from '../../src/kernel/adapters/tool/fs/grepTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string): ToolContext => ({ sessionId: 's1', workspaceRoot: root });

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({ id, name: 'grep', arguments: args });

/** 全工作区搜 `needle` 的基准输出（三个文本文件各 1 处；忽略目录与隐藏文件不参与）。 */
const ALL_NEEDLES =
  'alpha.ts:1:const needle = 1;\n' +
  'beta.md:2:needle in docs\n' +
  'sub/gamma.txt:1:needle nested\n' +
  '[grep: 扫描 3 个文件，命中 3 处]';

/**
 * 标准夹具：三个文本文件，外加一个被忽略目录（node_modules）和一个隐藏文件——两者都含关键字，
 * 任何全工作区搜索都不得把它们算进来。
 */
const seed = async (dir: string): Promise<void> => {
  await writeFile(join(dir, 'alpha.ts'), 'const needle = 1;\nconst other = 2;\nNEEDLE again\n', 'utf8');
  await writeFile(join(dir, 'beta.md'), 'nothing here\nneedle in docs\n', 'utf8');
  await mkdir(join(dir, 'sub'));
  await writeFile(join(dir, 'sub', 'gamma.txt'), 'needle nested\n', 'utf8');
  await writeFile(join(dir, '.hidden.txt'), 'needle hidden\n', 'utf8');
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(dir, 'node_modules', 'pkg', 'dep.js'), 'needle in dependency\n', 'utf8');
};

const withTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-grep-'));
  try {
    await seed(dir);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('⓪ 工具定义：名称 grep，必填 pattern', () => {
  const definition = new GrepTool(process.cwd()).definition;
  assert.equal(definition.name, 'grep');
  assert.deepEqual(definition.parameters.required, ['pattern']);
});

test('① 参数校验：空 pattern 失败且不扫描', async () => {
  await withTemp(async (dir) => {
    assert.deepEqual(await new GrepTool(dir).handle(callOf('c', { pattern: '' }), ctxOf(dir)), {
      callId: 'c',
      ok: false,
      error: 'pattern 不能为空',
    });
  });
});

test('② 非法正则：可读错误；含内联修饰符写法时附带行动提示', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const broken = await tool.handle(callOf('c1', { pattern: 'a(' }), ctxOf(dir));
    assert.equal(broken.ok, false);
    assert.match(broken.error ?? '', /^正则表达式非法: /);
    assert.ok(!(broken.error ?? '').includes('提示：'), '无内联修饰符时不附提示');

    const inline = await tool.handle(callOf('c2', { pattern: 'a(?i)b' }), ctxOf(dir));
    assert.equal(inline.ok, false);
    assert.match(inline.error ?? '', /^正则表达式非法: .+；提示：JS 正则不支持内联 \(\?i\) 等修饰符，请用 case_insensitive=true/);
  });
});

test('③ 正则安全筛查：灾难性回溯与超长模式在编译期被拒；字面量模式不过筛查', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const risky = await tool.handle(callOf('c1', { pattern: '(a+)+$' }), ctxOf(dir));
    assert.equal(risky.ok, false);
    assert.match(risky.error ?? '', /^正则被安全策略拒绝：/);

    const tooLong = await tool.handle(callOf('c2', { pattern: 'a'.repeat(501) }), ctxOf(dir));
    assert.match(tooLong.error ?? '', /^正则被安全策略拒绝：正则过长（501 > 500 字符）/);

    await writeFile(join(dir, 'literal.txt'), 'x (a+)+$ y\n', 'utf8');
    const literal = await tool.handle(callOf('c3', { pattern: '(a+)+$', literal: true }), ctxOf(dir));
    assert.equal(literal.ok, true);
    assert.equal(literal.output, 'literal.txt:1:x (a+)+$ y\n[grep: 扫描 4 个文件，命中 1 处]');
  });
});

test('④ 开头的内联修饰符被翻译成 flag；中段修饰符不翻译', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const translated = await tool.handle(callOf('c1', { pattern: '(?i)needle' }), ctxOf(dir));
    assert.equal(translated.output,
      'alpha.ts:1:const needle = 1;\n' +
      'alpha.ts:3:NEEDLE again\n' +
      'beta.md:2:needle in docs\n' +
      'sub/gamma.txt:1:needle nested\n' +
      '[grep: 扫描 3 个文件，命中 4 处]');

    const viaFlag = await tool.handle(callOf('c2', { pattern: 'needle', case_insensitive: true }), ctxOf(dir));
    assert.equal(viaFlag.output, translated.output);

    const multiline = await tool.handle(callOf('c3', { pattern: '(?im)^NEEDLE' }), ctxOf(dir));
    // 逐行匹配：`i` 照常生效；`m` 被接受，但对逐行测试没有可观测差异。
    assert.equal(
      multiline.output,
      'alpha.ts:3:NEEDLE again\nbeta.md:2:needle in docs\nsub/gamma.txt:1:needle nested\n[grep: 扫描 3 个文件，命中 3 处]',
    );
  });
});

test('⑤ 默认内容模式：逐行「文件:行号:文本」+ 统计脚注；忽略目录与隐藏文件不参与', async () => {
  await withTemp(async (dir) => {
    const result = await new GrepTool(dir).handle(callOf('c', { pattern: 'needle' }), ctxOf(dir));
    assert.deepEqual(result, { callId: 'c', ok: true, output: ALL_NEEDLES });
  });
});

test('⑥ 输出模式：files_with_matches / count；非法值回落 content', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const files = await tool.handle(callOf('c1', { pattern: 'needle', output_mode: 'files_with_matches' }), ctxOf(dir));
    assert.equal(files.output,
      'alpha.ts (1 处命中)\n' +
      'beta.md (1 处命中)\n' +
      'sub/gamma.txt (1 处命中)\n' +
      '[grep: 扫描 3 个文件，命中 3 处]');

    const count = await tool.handle(callOf('c2', { pattern: 'needle', output_mode: 'count' }), ctxOf(dir));
    assert.equal(count.output, 'alpha.ts: 1\nbeta.md: 1\nsub/gamma.txt: 1\n[grep: 扫描 3 个文件，命中 3 处]');

    const fallback = await tool.handle(callOf('c3', { pattern: 'needle', output_mode: 'bogus' }), ctxOf(dir));
    assert.equal(fallback.output, ALL_NEEDLES);
  });
});

test('⑦ 上下文行：命中行恒用 `:`、上下文用 `-`，重叠区间只打印一次', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const one = await tool.handle(callOf('c1', { pattern: 'other', context: 1, path: 'alpha.ts' }), ctxOf(dir));
    assert.equal(one.output, 'alpha.ts-1-const needle = 1;\nalpha.ts:2:const other = 2;\nalpha.ts-3-NEEDLE again\n[grep: 扫描 1 个文件，命中 1 处]');

    const overlap = await tool.handle(callOf('c2', { pattern: 'needle|other', context: 1, path: 'alpha.ts' }), ctxOf(dir));
    assert.equal(overlap.output, 'alpha.ts:1:const needle = 1;\nalpha.ts:2:const other = 2;\nalpha.ts-3-NEEDLE again\n[grep: 扫描 1 个文件，命中 2 处]');
  });
});

test('⑧ 上下文钳制：上限 10 行；负数与非数字按 0', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    // 文件以换行结尾 ⇒ `split('\n')` 带一个末尾空元素，上下文覆盖到文件尾时会多出一行空文本。
    const whole = 'alpha.ts-1-const needle = 1;\nalpha.ts:2:const other = 2;\nalpha.ts-3-NEEDLE again\nalpha.ts-4-\n[grep: 扫描 1 个文件，命中 1 处]';
    const clamped = await tool.handle(callOf('c1', { pattern: 'other', context: 99, path: 'alpha.ts' }), ctxOf(dir));
    assert.equal(clamped.output, whole);

    const none = 'alpha.ts:2:const other = 2;\n[grep: 扫描 1 个文件，命中 1 处]';
    for (const [id, context] of [['c2', -3], ['c3', 'x'], ['c4', null]] as const) {
      const result = await tool.handle(callOf(id, { pattern: 'other', context, path: 'alpha.ts' }), ctxOf(dir));
      assert.equal(result.output, none, `context=${String(context)}`);
    }
  });
});

test('⑨ 命中上限：达到上限必须显式回报；max_results 钳制到 [1, 1000]', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'multi.txt'), 'hit\nhit\nhit\n', 'utf8');
    const tool = new GrepTool(dir);
    const oneLine = 'multi.txt:1:hit\n[grep: 扫描 1 个文件，命中 3 处；已达上限 1，结果可能不完整]';
    for (const [id, maxResults] of [['c1', 1], ['c2', 0], ['c3', -7]] as const) {
      const result = await tool.handle(callOf(id, { pattern: 'hit', path: 'multi.txt', max_results: maxResults }), ctxOf(dir));
      assert.equal(result.output, oneLine, `max_results=${String(maxResults)}`);
    }

    // 跨文件：上限按「整文件」结算，达到上限后的文件不再读取（扫描数如实减少）。
    const across =
      'alpha.ts:1:const needle = 1;\n' +
      'beta.md:2:needle in docs\n' +
      '[grep: 扫描 2 个文件，命中 2 处；已达上限 2，结果可能不完整]';
    for (const [id, maxResults] of [['c4', 2], ['c5', 2.9]] as const) {
      const result = await tool.handle(callOf(id, { pattern: 'needle', max_results: maxResults }), ctxOf(dir));
      assert.equal(result.output, across, `max_results=${String(maxResults)}`);
    }

    const many = Array.from({ length: 1001 }, (_, i) => `many.txt:${String(i + 1)}:hit`);
    await writeFile(join(dir, 'many.txt'), `${many.map(() => 'hit').join('\n')}\n`, 'utf8');
    const capped = await tool.handle(callOf('c6', { pattern: 'hit', path: 'many.txt', max_results: 99999 }), ctxOf(dir));
    assert.equal(capped.output, `${many.slice(0, 1000).join('\n')}\n[grep: 扫描 1 个文件，命中 1001 处；已达上限 1000，结果可能不完整]`);
  });
});

test('⑩ 范围：单文件 / 子目录（容忍尾斜杠与反斜杠）/ `.` 与空白即全工作区', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const single = await tool.handle(callOf('c1', { pattern: 'needle', path: 'alpha.ts' }), ctxOf(dir));
    assert.equal(single.output, 'alpha.ts:1:const needle = 1;\n[grep: 扫描 1 个文件，命中 1 处]');

    for (const [id, path] of [['c2', 'sub/'], ['c3', 'sub\\'], ['c4', 'sub']] as const) {
      const result = await tool.handle(callOf(id, { pattern: 'needle', path }), ctxOf(dir));
      assert.equal(result.output, 'sub/gamma.txt:1:needle nested\n[grep: 扫描 1 个文件，命中 1 处]', path);
    }

    for (const [id, path] of [['c5', '.'], ['c6', '   ']] as const) {
      const result = await tool.handle(callOf(id, { pattern: 'needle', path }), ctxOf(dir));
      assert.equal(result.output, ALL_NEEDLES, `path=${JSON.stringify(path)}`);
    }
  });
});

test('⑪ 范围错误：越界与不存在都失败，给出可行动文案', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const outside = await tool.handle(callOf('c1', { pattern: 'needle', path: '../outside' }), ctxOf(dir));
    assert.deepEqual(outside, { callId: 'c1', ok: false, error: '路径越界: "../outside" 不在工作区内' });

    const missing = await tool.handle(callOf('c2', { pattern: 'needle', path: 'missing.txt' }), ctxOf(dir));
    assert.deepEqual(missing, { callId: 'c2', ok: false, error: '路径不存在: missing.txt' });
  });
});

test('⑫ glob 过滤：不匹配的文件根本不读（扫描数不含）；空串等于不过滤', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const docs = await tool.handle(callOf('c1', { pattern: 'needle', glob: '*.md' }), ctxOf(dir));
    assert.equal(docs.output, 'beta.md:2:needle in docs\n[grep: 扫描 1 个文件，命中 1 处]');

    const nested = await tool.handle(callOf('c2', { pattern: 'needle', glob: 'sub/*.txt' }), ctxOf(dir));
    assert.equal(nested.output, 'sub/gamma.txt:1:needle nested\n[grep: 扫描 1 个文件，命中 1 处]');

    const filtered = await tool.handle(callOf('c3', { pattern: 'needle', path: 'alpha.ts', glob: '*.md' }), ctxOf(dir));
    assert.equal(filtered.output, '（无命中）\n[grep: 扫描 0 个文件，命中 0 处]');

    const unfiltered = await tool.handle(callOf('c4', { pattern: 'needle', glob: '' }), ctxOf(dir));
    assert.equal(unfiltered.output, ALL_NEEDLES);
  });
});

test('⑬ 跳过二进制与超大文件并如实计数；NUL 只嗅探前 8 KiB', async () => {
  await withTemp(async (dir) => {
    const tool = new GrepTool(dir);
    const binary = await tool.handle(callOf('c0', { pattern: 'needle' }), ctxOf(dir));
    assert.equal(binary.output, ALL_NEEDLES, '夹具本身没有可跳过的文件');

    await writeFile(join(dir, 'binary.bin'), Buffer.from('a\0needle-in-binary', 'latin1'));
    const skippedBinary = await tool.handle(callOf('c1', { pattern: 'needle' }), ctxOf(dir));
    assert.equal(skippedBinary.output, `${ALL_NEEDLES.slice(0, -1)}；跳过 1 个（二进制/超大/不可读）]`);

    await rm(join(dir, 'binary.bin'));
    await writeFile(join(dir, 'huge.txt'), Buffer.alloc(GrepTool.MAX_FILE_BYTES + 1, 0x6e));
    const skippedHuge = await tool.handle(callOf('c2', { pattern: 'needle' }), ctxOf(dir));
    assert.equal(skippedHuge.output, `${ALL_NEEDLES.slice(0, -1)}；跳过 1 个（二进制/超大/不可读）]`);

    // 8 KiB 之后才出现 NUL：按文档口径不算二进制，照常扫描。
    await rm(join(dir, 'huge.txt'));
    const late = `${'a'.repeat(9000)}\0needle\n`;
    await writeFile(join(dir, 'late.bin'), late, 'utf8');
    const lateNul = await tool.handle(callOf('c3', { pattern: 'needle', path: 'late.bin' }), ctxOf(dir));
    assert.equal(lateNul.output, `late.bin:1:${late}[grep: 扫描 1 个文件，命中 1 处]`);
  });
});

test('⑭ 无命中：显式回报（无命中）与扫描数', async () => {
  await withTemp(async (dir) => {
    const result = await new GrepTool(dir).handle(callOf('c', { pattern: 'zzz-no-such-thing' }), ctxOf(dir));
    assert.equal(result.ok, true);
    assert.equal(result.output, '（无命中）\n[grep: 扫描 3 个文件，命中 0 处]');
  });
});

test('⑮ 遍历被截断 + 零候选：「0 命中」不可信，降级为错误；有候选时截断如实标注', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-grep-cut-'));
  try {
    for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(dir, name), 'plain\n', 'utf8');

    const failLoud = await new GrepTool(dir, 0).handle(callOf('c1', { pattern: 'zzz' }), ctxOf(dir));
    assert.deepEqual(failLoud, {
      callId: 'c1',
      ok: false,
      error:
        '文件遍历被上限截断，本次范围内一个候选文件都没走到 ⇒ "0 命中"不可信。' +
        '请用更具体的 path / glob 缩小范围（可先 list_dir 确认路径）。',
    });

    const noted = await new GrepTool(dir, 1).handle(callOf('c2', { pattern: 'zzz' }), ctxOf(dir));
    assert.equal(noted.output, '（无命中）\n[grep: 扫描 1 个文件，命中 0 处；文件遍历被上限截断]');

    // 遍历上限不影响单文件范围。
    const single = await new GrepTool(dir, 0).handle(callOf('c3', { pattern: 'plain', path: 'a.txt' }), ctxOf(dir));
    assert.equal(single.output, 'a.txt:1:plain\n[grep: 扫描 1 个文件，命中 1 处]');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('⑯ 工作区根：context.workspaceRoot 优先，空串回落到装配根', async () => {
  const other = await mkdtemp(join(tmpdir(), 'attestkern-grep-other-'));
  try {
    await withTemp(async (dir) => {
      const tool = new GrepTool(other);
      assert.equal((await tool.handle(callOf('c1', { pattern: 'needle' }), ctxOf(dir))).output, ALL_NEEDLES);
      const fallback = await tool.handle(callOf('c2', { pattern: 'needle' }), ctxOf(''));
      assert.equal(fallback.output, '（无命中）\n[grep: 扫描 0 个文件，命中 0 处]');
    });
  } finally {
    await rm(other, { recursive: true, force: true });
  }
});

test('⑰ 字面量模式：按原文匹配；正则模式下 `.` 是通配', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'dot.txt'), 'a.b\naXb\n', 'utf8');
    const tool = new GrepTool(dir);
    const literal = await tool.handle(callOf('c1', { pattern: 'a.b', literal: true, path: 'dot.txt' }), ctxOf(dir));
    assert.equal(literal.output, 'dot.txt:1:a.b\n[grep: 扫描 1 个文件，命中 1 处]');

    const regex = await tool.handle(callOf('c2', { pattern: 'a.b', path: 'dot.txt' }), ctxOf(dir));
    assert.equal(regex.output, 'dot.txt:1:a.b\ndot.txt:2:aXb\n[grep: 扫描 1 个文件，命中 2 处]');
  });
});

test('⑱ 多字节文本：按解码后的 UTF-8 匹配', async () => {
  await withTemp(async (dir) => {
    await writeFile(join(dir, 'zh.txt'), '你好 needle\n', 'utf8');
    const result = await new GrepTool(dir).handle(callOf('c', { pattern: '你好', path: 'zh.txt' }), ctxOf(dir));
    assert.equal(result.output, 'zh.txt:1:你好 needle\n[grep: 扫描 1 个文件，命中 1 处]');
  });
});
