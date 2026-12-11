/**
 * 覆盖补测：`adapters/tool/lsp/lspWorkspaceSymbolsTool.ts`（全局符号的工具层）。
 *
 * 覆盖：参数校验（query / kind 词表 / 工作区越界）、可选端口缺失、kind 精确与 `symbol` 家族、
 * 路径段序列过滤（目录 / 文件 / 反斜杠 / 空过滤）、稳定排序渲染、LSP 异常转可读错误。
 *
 * 已知实现/文档差异（只报告，不在本文件改源码）：`underPath` 的 JSDoc 写「文件过滤串必须落在
 * 路径末尾（`a.ts` 不该匹配 `deep/a.ts`）」，但 `containsRun` 实际检索**任意位置**的连续段，
 * 故 `a.ts` 会命中 `deep/a.ts`。本文件的判据按**实际行为**断言。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, test } from 'vitest';

import { LspWorkspaceSymbolsTool } from '../../../../src/kernel/adapters/tool/lsp/lspWorkspaceSymbolsTool.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { LspWorkspaceSymbol } from '../../../../src/contracts/ports/tool/lsp/lspWorkspaceSymbol.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-k-lsp-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const context: ToolContext = { sessionId: 'sess-lsp', workspaceRoot: root };

const call = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-lsp',
  name: 'lsp_workspace_symbols',
  arguments: args,
});

const symbol = (
  name: string,
  kind: LspWorkspaceSymbol['kind'],
  file: string,
  line = 1,
  character = 1,
  container?: string,
): LspWorkspaceSymbol => ({
  name,
  kind,
  file,
  range: { start: { line, character }, end: { line, character } },
  ...(container !== undefined ? { container } : {}),
});

const lspStub = (
  workspaceSymbols?: (query: string) => Promise<readonly LspWorkspaceSymbol[]>,
): LspPort => {
  const base = {
    name: 'stub',
    definition: async () => [],
    references: async () => [],
    hover: async () => undefined,
    shutdown: async () => undefined,
    ...(workspaceSymbols !== undefined ? { workspaceSymbols } : {}),
  };
  return base as LspPort;
};

const toolWith = (workspaceSymbols?: (query: string) => Promise<readonly LspWorkspaceSymbol[]>) =>
  new LspWorkspaceSymbolsTool(lspStub(workspaceSymbols));

test('参数：query 缺失 / 空白 ⇒ 明确失败', async () => {
  const result = await toolWith(async () => []).handle(call({}), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /缺少查询参数: query/);

  const blank = await toolWith(async () => []).handle(call({ query: '   ' }), context);
  assert.equal(blank.ok, false);
});

test('参数：kind 词表（非法值拒绝；小写单词与 symbol#n 合法）', async () => {
  const tool = toolWith(async () => []);
  for (const bad of ['Function', 'bad kind', 'symbol#x', '#1', '']) {
    const result = await tool.handle(call({ query: 'x', kind: bad }), context);
    if (bad === '') {
      // 空串 = 不过滤，不是非法值。
      assert.equal(result.ok, true);
    } else {
      assert.equal(result.ok, false, bad);
      assert.match(String(result.error), /kind 过滤取值非法/);
    }
  }
  const family = await tool.handle(call({ query: 'x', kind: 'symbol#12' }), context);
  assert.equal(family.ok, true, family.error);
});

test('参数：file 越界 ⇒ 拒绝（工作区边界校验）', async () => {
  const outside = resolve(root, '..', 'outside.ts');
  const result = await toolWith(async () => []).handle(call({ query: 'x', file: outside }), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /路径越界/);

  // 工作区根为空串时跳过越界校验（调用方未提供根）。
  const loose = await toolWith(async () => []).handle(call({ query: 'x', file: outside }), {
    sessionId: 's',
    workspaceRoot: '',
  });
  assert.equal(loose.ok, true);
});

test('端口缺失（未实现 workspaceSymbols）⇒ 空结果提示，不抛错', async () => {
  const tool = toolWith();
  const result = await tool.handle(call({ query: 'missing' }), context);
  assert.equal(result.ok, true);
  assert.equal(result.output, '未找到符号: missing');
});

test('空结果：回显路径过滤条件（区分「服务器没有」与「本地滤掉」）', async () => {
  const tool = toolWith(async () => []);
  const result = await tool.handle(call({ query: 'foo', file: 'src' }), context);
  assert.equal(result.ok, true);
  assert.equal(result.output, '未找到符号: foo（已按路径过滤: src）');
});

test('kind 过滤：精确命中 + `symbol` 家族前缀（symbol#n）', async () => {
  const symbols = [
    symbol('a', 'function', join(root, 'src', 'a.ts')),
    symbol('b', 'class', join(root, 'src', 'b.ts')),
    symbol('c', 'symbol#12', join(root, 'src', 'c.ts')),
  ];
  const tool = toolWith(async () => symbols);

  const funcs = await tool.handle(call({ query: 'x', kind: 'function' }), context);
  assert.equal(funcs.ok, true);
  assert.match(String(funcs.output), /function a/);
  assert.doesNotMatch(String(funcs.output), /class b/);

  const family = await tool.handle(call({ query: 'x', kind: 'symbol' }), context);
  assert.match(String(family.output), /symbol#12 c/);

  const exactFamily = await tool.handle(call({ query: 'x', kind: 'symbol#12' }), context);
  assert.match(String(exactFamily.output), /symbol#12 c/);

  const miss = await tool.handle(call({ query: 'x', kind: 'class' }), context);
  assert.doesNotMatch(String(miss.output), /function a/);
  assert.doesNotMatch(String(miss.output), /symbol#12 c/);
});

test('file 过滤：目录段命中 / 文件段命中 / 非连续段不命中 / 过长的过滤串不命中', async () => {
  const symbols = [
    symbol('deep', 'function', '/repo/deep/a.ts'),
    symbol('src', 'function', '/repo/src/b.ts'),
    symbol('noise', 'function', '/repo/srcfoo/c.ts'),
  ];
  const tool = toolWith(async () => symbols);

  const dirHit = await tool.handle(call({ query: 'x', file: 'src' }), context);
  assert.match(String(dirHit.output), /function src/);
  assert.doesNotMatch(String(dirHit.output), /function deep/);
  assert.doesNotMatch(String(dirHit.output), /srcfoo c/);

  // 实际行为：`a.ts` 会命中 `deep/a.ts`（与 JSDoc 的「必须落在末尾」相反，见文件头说明）。
  const fileHit = await tool.handle(call({ query: 'x', file: 'a.ts' }), context);
  assert.match(String(fileHit.output), /function deep/);

  // 过滤段必须连续：'repo/b.ts' 在 /repo/src/b.ts 里不连续。
  const notContiguous = await tool.handle(call({ query: 'x', file: 'repo/b.ts' }), context);
  assert.match(String(notContiguous.output), /未找到符号: x/);

  // 过滤段比文件段多 ⇒ 不命中。
  const longer = await tool.handle(call({ query: 'x', file: 'a/b/c' }), context);
  assert.match(String(longer.output), /未找到符号: x/);

  // 反斜杠分隔符归一。
  const backslash = await tool.handle(call({ query: 'x', file: 'repo\\deep' }), context);
  assert.match(String(backslash.output), /function deep/);

  // 过滤段比文件的段数还多（早期返回 false 的短路分支）。
  const shortPath = await toolWith(async () => [symbol('flat', 'function', '/x')]).handle(
    call({ query: 'x', file: 'x/y/z' }),
    context,
  );
  assert.match(String(shortPath.output), /未找到符号: x/);

  // 纯分隔符 = 不过滤（工作区根为空串时跳过越界校验，否则 `///` 会解析成盘符根）。
  const separators = await tool.handle(call({ query: 'x', file: '///' }), {
    sessionId: 's',
    workspaceRoot: '',
  });
  assert.match(String(separators.output), /function deep/);
});

test('渲染：按文件/行/列/名稳定排序，容器名标注，无容器不标注', async () => {
  const symbols = [
    symbol('z', 'function', '/repo/b.ts', 3, 2, 'Outer'),
    symbol('a', 'class', '/repo/a.ts', 9, 1),
    symbol('b', 'function', '/repo/b.ts', 1, 5),
    symbol('a', 'function', '/repo/b.ts', 3, 2),
  ];
  const result = await toolWith(async () => symbols).handle(call({ query: 'x' }), context);
  assert.equal(result.ok, true);
  assert.equal(
    result.output,
    [
      'class a — /repo/a.ts:9:1',
      'function b — /repo/b.ts:1:5',
      'function a — /repo/b.ts:3:2',
      'function z [在 Outer 中] — /repo/b.ts:3:2',
    ].join('\n'),
  );
});

test('LSP 异常 ⇒ 可读错误（不向上抛）', async () => {
  const tool = toolWith(async () => {
    throw new Error('server is down');
  });
  const result = await tool.handle(call({ query: 'x' }), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /LSP 全局符号查询失败: server is down/);
});
