/**
 * 覆盖补测：`adapters/tool/lsp/lspDocumentSymbolsTool.ts`（文档符号目录工具）。
 *
 * LSP 端口用桩实现（`symbols` 可缺省 / 抛错），工作区边界用真实临时目录。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { LspDocumentSymbolsTool } from '../../../../src/kernel/adapters/tool/lsp/lspDocumentSymbolsTool.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { LspSymbol } from '../../../../src/contracts/ports/tool/lsp/lspSymbol.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-lsp-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

/** 构造只实现必要方法的 LSP 桩（`symbols` 可选）。 */
const lspOf = (symbols?: (file: string) => Promise<readonly LspSymbol[]>): LspPort => {
  const base = {
    name: 'stub',
    definition: () => Promise.resolve([]),
    references: () => Promise.resolve([]),
    hover: () => Promise.resolve(undefined),
    shutdown: () => Promise.resolve(),
  };
  return (symbols === undefined ? base : { ...base, symbols }) as LspPort;
};

const symbol = (name: string, line: number, character: number, file = '/work/a.ts'): LspSymbol => ({
  name,
  kind: 'method',
  file,
  range: { start: { line, character }, end: { line, character: character + 1 } },
});

const call = (args: Record<string, unknown>): ToolCall => ({ id: 'call-lsp', name: 'lsp_document_symbols', arguments: args });

const contextOf = (workspaceRoot: string): ToolContext => ({ sessionId: 'sess-lsp', workspaceRoot });

test('工具定义：file 必填，名称来自 LSP 工具名常量', () => {
  const tool = new LspDocumentSymbolsTool(lspOf());
  assert.equal(tool.definition.name, 'lsp_document_symbols');
  assert.deepEqual(tool.definition.parameters.required, ['file']);
});

test('缺少 file / 空白 file ⇒ 失败（trim 后判空）', async () => {
  const tool = new LspDocumentSymbolsTool(lspOf());
  for (const args of [{}, { file: '' }, { file: '   ' }]) {
    const result = await tool.handle(call(args), contextOf(''));
    assert.equal(result.ok, false);
    assert.equal(result.error, '缺少文件参数: file');
  }
});

test('工作区边界：越界文件直接拒绝，不调用 LSP', async () => {
  const root = await tempRoot();
  let called = 0;
  const tool = new LspDocumentSymbolsTool(
    lspOf(() => {
      called += 1;
      return Promise.resolve([]);
    }),
  );
  const outside = await tool.handle(call({ file: '../outside.ts' }), contextOf(root));
  assert.equal(outside.ok, false);
  assert.match(String(outside.error), /路径越界/);
  assert.equal(called, 0);

  const inside = await tool.handle(call({ file: 'src/a.ts' }), contextOf(root));
  assert.equal(inside.ok, true, inside.error);
  assert.equal(called, 1);
});

test('workspaceRoot 为空 ⇒ 跳过边界校验（相对路径交给 LSP）', async () => {
  const tool = new LspDocumentSymbolsTool(lspOf(() => Promise.resolve([])));
  const result = await tool.handle(call({ file: '../anywhere.ts' }), contextOf('   '));
  assert.equal(result.ok, true, result.error);
});

test('端口未实现 symbols / 返回空 ⇒ 「未找到符号」', async () => {
  const noSymbols = new LspDocumentSymbolsTool(lspOf());
  const absent = await noSymbols.handle(call({ file: 'a.ts' }), contextOf(''));
  assert.deepEqual(absent, { callId: 'call-lsp', ok: true, output: '未找到符号' });

  const empty = new LspDocumentSymbolsTool(lspOf(() => Promise.resolve([])));
  const none = await empty.handle(call({ file: 'a.ts' }), contextOf(''));
  assert.equal(none.output, '未找到符号');
});

test('符号按（行, 列）稳定排序并逐行渲染', async () => {
  const tool = new LspDocumentSymbolsTool(
    lspOf(() =>
      Promise.resolve([
        symbol('late', 9, 1),
        symbol('class A', 1, 7),
        symbol('early', 1, 3),
      ]),
    ),
  );
  const result = await tool.handle(call({ file: 'a.ts' }), contextOf(''));
  assert.equal(
    result.output,
    [
      'method early — /work/a.ts:1:3',
      'method class A — /work/a.ts:1:7',
      'method late — /work/a.ts:9:1',
    ].join('\n'),
  );
});

test('LSP 抛错 ⇒ ok:false，错误前缀 + 原始信息', async () => {
  const tool = new LspDocumentSymbolsTool(
    lspOf(() => Promise.reject(new Error('server crashed'))),
  );
  const result = await tool.handle(call({ file: 'a.ts' }), contextOf(''));
  assert.equal(result.ok, false);
  assert.equal(result.error, 'LSP 符号查询失败: server crashed');
});

test('空白文件参数被 trim 后再交给 LSP', async () => {
  const seen: string[] = [];
  const tool = new LspDocumentSymbolsTool(
    lspOf((file) => {
      seen.push(file);
      return Promise.resolve([symbol('x', 1, 1)]);
    }),
  );
  await tool.handle(call({ file: '  src/a.ts  ' }), contextOf(''));
  assert.deepEqual(seen, ['src/a.ts']);
});
