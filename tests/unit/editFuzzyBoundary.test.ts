/**
 * CR4（R4/p18-2）：`edit` 的模糊匹配必须有边界，且回报命中行号与**命中原文**。
 *
 * 旧实现把 old_string 首尾空白整段丢弃且无词/行边界：`foo();` 的模糊匹配会命中
 * `myfoo();` 内部（带缩进的 old_string 更甚——缩进被丢掉后连「前面该有空白」都不再要求）。
 * 工具契约是「匹配必须唯一，否则拒绝，绝不猜测性改写」，改到另一个标识符内部属于改错位置，
 * 而旧回报只有一句［空白折叠匹配］，模型无从发现。
 *
 * 注意：**精确**子串匹配仍按字面命中（`foo();` 出现在 `myfoo();` 里属字面事实，不是猜测）；
 * 本文件用「带缩进的 old_string」强制走模糊路径，那才是 CR 指出的缺陷面。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { EditFileTool } from '../../src/kernel/adapters/tool/fs/editFileTool.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const ctxOf = (root: string): ToolContext => ({ sessionId: 's-fuzzy', workspaceRoot: root });

const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'c-fuzzy',
  name: 'edit',
  arguments: args,
});

/** 在临时工作区里放一个指定内容的文件执行，收尾清掉协调器缓存。 */
const withContent = async <T>(
  content: string,
  fn: (dir: string, file: string) => Promise<T>,
): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-fuzzy-'));
  try {
    await writeFile(join(dir, 'a.ts'), content, 'utf8');
    return await fn(dir, join(dir, 'a.ts'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

test('CR4/p18-2：`myfoo();` 不得被带缩进的 `foo();` 模糊命中', async () => {
  await withContent('const a = myfoo();\n', async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf({ path: 'a.ts', old_string: ' foo();', new_string: 'bar();' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.ok(result.error?.includes('未找到 old_string'), result.error);
    assert.equal(await readFile(file, 'utf8'), 'const a = myfoo();\n', '一个字节都不得改写');
  });
});

test('CR4/p18-2：多行缩进的 old_string 也不得落进更长标识符内部', async () => {
  await withContent('const x = myfoo();\n', async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf({ path: 'a.ts', old_string: '    foo();', new_string: 'bar();' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, false);
    assert.equal(await readFile(file, 'utf8'), 'const x = myfoo();\n');
  });
});

test('CR4/p18-2：词边界处仍可命中，并回报命中行号与命中原文', async () => {
  await withContent('myfoo();\nfoo();\n', async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf({ path: 'a.ts', old_string: ' foo();', new_string: 'bar();' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    assert.ok(result.output?.includes('首次命中在第 2 行'), result.output);
    assert.ok(result.output?.includes('命中原文：\nfoo();'), result.output);
    assert.equal(await readFile(file, 'utf8'), 'myfoo();\nbar();\n');
  });
});

test('CR4/p18-2：缩进差异仍被容忍（行首空白即边界），只是不允许更长的标识符', async () => {
  await withContent('\tfoo();\n', async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf({ path: 'a.ts', old_string: '    foo();', new_string: 'bar();' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(await readFile(file, 'utf8'), '\tbar();\n');
  });
});

test('CR4/p18-2：标点邻接被视为边界（`x=foo();` 可命中）', async () => {
  await withContent('x=foo();\n', async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf({ path: 'a.ts', old_string: ' foo();', new_string: 'bar();' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(await readFile(file, 'utf8'), 'x=bar();\n');
  });
});
