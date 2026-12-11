/**
 * LSP 工具的工作区边界（2026-11-10 安全审计回归）。
 *
 * 旧实现只校验 file 非空，模型可让语言服务器 didOpen 工作区外任意文件（内容进服务器、
 * hover/诊断/符号结果再回灌上下文），绕过 fs 工具统一的工作区白名单。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import { LspToolsShared } from '../../src/kernel/adapters/tool/lsp/lspToolsShared.ts';
import { join } from 'node:path';

test('工作区内相对路径放行；越界相对/绝对路径拒绝', () => {
  const root = process.cwd();
  assert.equal(LspToolsShared.outsideWorkspace('src/index.ts', root), undefined);
  assert.ok(LspToolsShared.outsideWorkspace(join(root, 'src', 'index.ts'), root) === undefined);
  assert.equal(typeof LspToolsShared.outsideWorkspace('../outside.ts', root), 'string');
  assert.equal(typeof LspToolsShared.outsideWorkspace('/etc/passwd', root), 'string');
});

test('parseTarget 把越界路径转成可行动错误（不把路径交给 LSP）', () => {
  const root = process.cwd();
  const call: ToolCall = {
    id: 'c1',
    name: 'lsp_hover',
    arguments: { file: '../../secret.ts', line: 1, character: 1 },
  };
  const target = LspToolsShared.parseTarget(call, root);
  assert.ok('error' in target, '越界路径必须返回 error');
  assert.match(target.error, /路径越界/u);

  const inside = LspToolsShared.parseTarget(
    { ...call, arguments: { file: 'src/index.ts', line: 1, character: 1 } },
    root,
  );
  assert.ok(!('error' in inside));
  assert.equal(inside.file, 'src/index.ts');
});
