/**
 * 覆盖补测：LSP 工具族（诊断 / 定义 / 引用 / 悬停 / 状态 + 诊断渲染）。
 *
 * LSP 端口全部是桩（`diagnostics` 可缺省 / 抛错），工作区边界用真实临时目录；
 * 覆盖无诊断、fresh/stale 渲染、条数上限、截断提示、错误映射与状态文案。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { LspDiagnosticsTool } from '../../../../src/kernel/adapters/tool/lsp/lspDiagnosticsTool.ts';
import { LspDiagnosticsRenderer } from '../../../../src/kernel/adapters/tool/lsp/lspDiagnosticsRenderer.ts';
import { LspGoToDefinitionTool } from '../../../../src/kernel/adapters/tool/lsp/lspGoToDefinitionTool.ts';
import { LspFindReferencesTool } from '../../../../src/kernel/adapters/tool/lsp/lspFindReferencesTool.ts';
import { LspHoverTool } from '../../../../src/kernel/adapters/tool/lsp/lspHoverTool.ts';
import { LspStatusTool } from '../../../../src/kernel/adapters/tool/lsp/lspStatusTool.ts';
import type { LspDiagnostic } from '../../../../src/contracts/ports/tool/lsp/lspDiagnostic.ts';
import type { LspDiagnosticReport } from '../../../../src/contracts/ports/tool/lsp/lspDiagnosticReport.ts';
import type { LspLocation } from '../../../../src/contracts/ports/tool/lsp/lspLocation.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-lspfamily-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const context: ToolContext = { sessionId: 'sess-lsp', workspaceRoot: '' };
const call = (name: string, args: Record<string, unknown>): ToolCall => ({ id: 'call-lsp', name, arguments: args });

const location = (line: number, character: number): LspLocation => ({
  uri: 'file:///work/a.ts',
  range: { start: { line, character }, end: { line, character: character + 1 } },
});

const diagnostic = (overrides: Partial<LspDiagnostic> = {}): LspDiagnostic => ({
  file: '/work/a.ts',
  range: { start: { line: 2, character: 5 }, end: { line: 2, character: 9 } },
  severity: 'error',
  message: '类型不匹配',
  ...overrides,
});

const reportOf = (overrides: Partial<LspDiagnosticReport> = {}): LspDiagnosticReport => ({
  file: '/work/a.ts',
  diagnostics: [],
  status: 'fresh',
  ...overrides,
});

/** 只实现被测方法的最小 LSP 端口。 */
const portOf = (overrides: Partial<LspPort> = {}): LspPort =>
  ({
    name: 'stub-lsp',
    definition: () => Promise.resolve([]),
    references: () => Promise.resolve([]),
    hover: () => Promise.resolve(undefined),
    shutdown: () => Promise.resolve(),
    ...overrides,
  }) as LspPort;

test('lsp_diagnostics：工具定义 file 必填；空 file / 越界文件直接拒绝', async () => {
  const root = await tempRoot();
  let calls = 0;
  const tool = new LspDiagnosticsTool(
    portOf({
      diagnostics: () => {
        calls += 1;
        return Promise.resolve(reportOf());
      },
    }),
  );
  assert.equal(tool.definition.name, 'lsp_diagnostics');
  assert.deepEqual(tool.definition.parameters.required, ['file']);

  const missing = await tool.handle(call('lsp_diagnostics', { file: '  ' }), context);
  assert.equal(missing.error, '缺少文件参数: file');

  const outside = await tool.handle(call('lsp_diagnostics', { file: '../x.ts' }), {
    ...context,
    workspaceRoot: root,
  });
  assert.match(String(outside.error), /路径越界/);
  assert.equal(calls, 0);
});

test('lsp_diagnostics：端口未实现 diagnostics ⇒ 明确失败（不注册假能力）', async () => {
  const tool = new LspDiagnosticsTool(portOf());
  const result = await tool.handle(call('lsp_diagnostics', { file: 'a.ts' }), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, '当前 LSP 适配器不支持诊断（LspPort.diagnostics 未实现）');
});

test('lsp_diagnostics：fresh 报告经唯一渲染口径输出；端口异常带前缀', async () => {
  const tool = new LspDiagnosticsTool(
    portOf({ diagnostics: () => Promise.resolve(reportOf({ diagnostics: [diagnostic({ code: 'TS1' })] })) }),
  );
  const result = await tool.handle(call('lsp_diagnostics', { file: 'a.ts' }), context);
  assert.equal(result.ok, true);
  assert.match(String(result.output), /共 1 条诊断/);
  assert.match(String(result.output), /error 2:5 类型不匹配 \[TS1\]/);

  const failing = new LspDiagnosticsTool(
    portOf({ diagnostics: () => Promise.reject(new Error('server down')) }),
  );
  const failed = await failing.handle(call('lsp_diagnostics', { file: 'a.ts' }), context);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'LSP 诊断失败: server down');
});

test('render：stale 绝不渲染成「通过」；缓存为空/非空两种文案', () => {
  const empty = LspDiagnosticsRenderer.render(reportOf({ status: 'stale' }));
  assert.match(empty, /未在等待窗口内收到语言服务器的诊断推送（缓存也是空的）/);
  assert.match(empty, /\*\*这不代表没有错误\*\*/);
  assert.match(empty, /请勿据此判定「编译通过」/);

  const cached = LspDiagnosticsRenderer.render(
    reportOf({ status: 'stale', diagnostics: [diagnostic(), diagnostic()] }),
  );
  assert.match(cached, /以下是 2 条缓存结果/);
});

test('render：fresh 无诊断 ⇒ 明确通过；有诊断按上限截断并追加「另有 N 条」', () => {
  assert.equal(
    LspDiagnosticsRenderer.render(reportOf()),
    '/work/a.ts: 无诊断（该文件的语法/类型检查通过）。',
  );

  const many = Array.from({ length: 3 }, (_, index) =>
    diagnostic({ message: `m${String(index)}`, severity: index === 1 ? 'warning' : 'info' }),
  );
  const limited = LspDiagnosticsRenderer.render(reportOf({ diagnostics: many }), 2);
  assert.match(limited, /共 3 条诊断/);
  assert.match(limited, /info 2:5 m0/);
  assert.match(limited, /warning 2:5 m1/);
  assert.doesNotMatch(limited, /m2/);
  assert.match(limited, /… 另有 1 条未显示/);

  // max <= 0 收窄为 1。
  const atLeastOne = LspDiagnosticsRenderer.render(reportOf({ diagnostics: many }), 0);
  assert.match(atLeastOne, /info 2:5 m0/);
  assert.doesNotMatch(atLeastOne, /m1/);

  // 无 code 时不带方括号。
  const noCode = LspDiagnosticsRenderer.render(reportOf({ diagnostics: [diagnostic()] }));
  assert.doesNotMatch(noCode, /\[/);
});

test('hasErrors：仅 fresh 的 error 级诊断算错误（stale 不制造噪声）', () => {
  assert.equal(LspDiagnosticsRenderer.hasErrors(reportOf({ diagnostics: [diagnostic()] })), true);
  assert.equal(
    LspDiagnosticsRenderer.hasErrors(reportOf({ diagnostics: [diagnostic({ severity: 'warning' })] })),
    false,
  );
  assert.equal(LspDiagnosticsRenderer.hasErrors(reportOf()), false);
  assert.equal(
    LspDiagnosticsRenderer.hasErrors(reportOf({ status: 'stale', diagnostics: [diagnostic()] })),
    false,
  );
});

test('lsp_diagnostics：缺少 file 键（不是空白串）同样拒绝', async () => {
  const tool = new LspDiagnosticsTool(portOf({ diagnostics: () => Promise.resolve(reportOf()) }));
  const result = await tool.handle(call('lsp_diagnostics', {}), context);
  assert.equal(result.error, '缺少文件参数: file');
});

test('lsp_find_references / lsp_hover：非法目标（缺 file / 非法行列）直接失败', async () => {
  const refs = new LspFindReferencesTool(portOf());
  const hover = new LspHoverTool(portOf());
  for (const args of [{}, { file: 'a.ts' }, { file: 'a.ts', line: 0, character: 1 }]) {
    const refsResult = await refs.handle(call('lsp_find_references', args), context);
    assert.equal(refsResult.ok, false);
    const hoverResult = await hover.handle(call('lsp_hover', args), context);
    assert.equal(hoverResult.ok, false);
  }
});

test('lsp_go_to_definition：参数校验 / 无定义 / 多位置渲染 / 异常', async () => {
  const tool = new LspGoToDefinitionTool(
    portOf({ definition: () => Promise.resolve([location(3, 7), location(9, 1)]) }),
  );
  assert.deepEqual(tool.definition.parameters.required, ['file', 'line', 'character']);

  for (const args of [
    {},
    { file: 'a.ts' },
    { file: 'a.ts', line: 0, character: 1 },
    { file: 'a.ts', line: 1.5, character: 1 },
    { file: 'a.ts', line: 1, character: 0 },
  ]) {
    const invalid = await tool.handle(call('lsp_go_to_definition', args), context);
    assert.equal(invalid.ok, false);
  }

  const found = await tool.handle(call('lsp_go_to_definition', { file: 'a.ts', line: 3, character: 7 }), context);
  assert.equal(found.output, 'file:///work/a.ts:3:7\nfile:///work/a.ts:9:1');

  const none = new LspGoToDefinitionTool(portOf({ definition: () => Promise.resolve([]) }));
  const empty = await none.handle(call('lsp_go_to_definition', { file: 'a.ts', line: 1, character: 1 }), context);
  assert.equal(empty.output, '未找到定义');

  const failing = new LspGoToDefinitionTool(portOf({ definition: () => Promise.reject('boom') }));
  const error = await failing.handle(call('lsp_go_to_definition', { file: 'a.ts', line: 1, character: 1 }), context);
  assert.equal(error.error, 'LSP 跳转定义失败: boom');
});

test('lsp_find_references：无引用 / 列表渲染 / 异常', async () => {
  const tool = new LspFindReferencesTool(portOf({ references: () => Promise.resolve([location(1, 2)]) }));
  assert.deepEqual(tool.definition.parameters.required, ['file', 'line', 'character']);
  const found = await tool.handle(call('lsp_find_references', { file: 'a.ts', line: 1, character: 2 }), context);
  assert.equal(found.output, 'file:///work/a.ts:1:2');

  const none = new LspFindReferencesTool(portOf({ references: () => Promise.resolve([]) }));
  const empty = await none.handle(call('lsp_find_references', { file: 'a.ts', line: 1, character: 2 }), context);
  assert.equal(empty.output, '未找到引用');

  const failing = new LspFindReferencesTool(portOf({ references: () => Promise.reject(new Error('x')) }));
  const error = await failing.handle(call('lsp_find_references', { file: 'a.ts', line: 1, character: 2 }), context);
  assert.equal(error.error, 'LSP 查找引用失败: x');
});

test('lsp_hover：文档 / 无文档提示 / 异常', async () => {
  const withDoc = new LspHoverTool(portOf({ hover: () => Promise.resolve('### 文档') }));
  const result = await withDoc.handle(call('lsp_hover', { file: 'a.ts', line: 1, character: 1 }), context);
  assert.equal(result.output, '### 文档');

  const withoutDoc = new LspHoverTool(portOf({ hover: () => Promise.resolve(undefined) }));
  const empty = await withoutDoc.handle(call('lsp_hover', { file: 'a.ts', line: 1, character: 1 }), context);
  assert.equal(empty.output, '无悬停文档');

  const failing = new LspHoverTool(portOf({ hover: () => Promise.reject('bad') }));
  const error = await failing.handle(call('lsp_hover', { file: 'a.ts', line: 1, character: 1 }), context);
  assert.equal(error.error, 'LSP 悬停失败: bad');
});

test('lsp_status：ready 三种状态如实回传后端名', async () => {
  const undefinedReady = new LspStatusTool(portOf());
  assert.match(
    String((await undefinedReady.handle(call('lsp_status', {}), context)).output),
    /LSP 代码导航可用｜后端: stub-lsp/,
  );

  const ready = new LspStatusTool(portOf({ ready: true }));
  assert.match(String((await ready.handle(call('lsp_status', {}), context)).output), /已就绪/);

  const notReady = new LspStatusTool(portOf({ ready: false }));
  assert.match(
    String((await notReady.handle(call('lsp_status', {}), context)).output),
    /未连接（首次查询时自动启动）/,
  );
});
