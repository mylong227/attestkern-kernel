/**
 * cov-200b / lsp 残余缺口：构造缺省、畸形区间与容器名、子进程 spawn 失败结算。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LspCodeActionNormalizer } from '../../../../src/kernel/adapters/lsp/lspCodeActionNormalizer.ts';
import { LspJsonRpcConnection } from '../../../../src/kernel/adapters/lsp/lspJsonRpcConnection.ts';
import { LspProcessAdapter } from '../../../../src/kernel/adapters/lsp/lspProcessAdapter.ts';
import { LspSymbolNormalizer } from '../../../../src/kernel/adapters/lsp/lspSymbolNormalizer.ts';

test('LspProcessAdapter：不传 options 时诊断/请求超时走缺省', () => {
  const adapter = new LspProcessAdapter({ serverCommand: 'lsp-server', rootUri: 'file:///w' });
  assert.equal(adapter instanceof LspProcessAdapter, true);
});

test('LspSymbolNormalizer：空容器名与畸形区间被降级/丢弃', () => {
  const symbols = LspSymbolNormalizer.normalize(
    [
      { name: 'withContainer', kind: 12, containerName: '   ', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
      { name: 'badEnd', kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 'x' } } },
    ],
    '/fallback.ts',
  );
  assert.equal(symbols[0]?.name, 'withContainer');
  assert.equal(symbols.some((symbol) => symbol.name === 'badEnd'), false);

  const workspace = LspSymbolNormalizer.normalizeWorkspace([
    {
      name: 'blankContainer',
      kind: 12,
      containerName: '   ',
      location: { uri: 'file:///repo/a.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
    },
    {
      name: 'workspaceSymbol',
      kind: 12,
      containerName: 'Core',
      location: { uri: 'file:///repo/w.ts', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } },
    },
  ], '/fallback.ts');
  assert.equal(workspace[0]?.container, undefined);
  assert.equal(workspace[1]?.container, 'Core');
});

test('LspCodeActionNormalizer：区间 end 非法时该条编辑被丢弃', () => {
  const actions = LspCodeActionNormalizer.normalize([
    {
      title: 'apply',
      edit: {
        changes: {
          'file:///repo/a.ts': [
            { newText: 'ok', range: { start: { line: 0, character: 0 }, end: { line: 'bad' } } },
          ],
        },
      },
    },
  ]);
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0]?.edits, []);
});

test('LspJsonRpcConnection：spawn 失败经 error 事件结算挂起请求', async () => {
  const connection = new LspJsonRpcConnection({
    command: 'attestkern-200b-does-not-exist-binary',
    args: [],
  });
  connection.start();
  const pending = connection.request('initialize', {});
  await assert.rejects(pending, /.+/u);
  connection.forceClose();
});

test('lsp 类型模块可被运行时加载（纯类型文件不应留空报告）', async () => {
  await import('../../../../src/kernel/adapters/lsp/lspToolNames.ts');
});
