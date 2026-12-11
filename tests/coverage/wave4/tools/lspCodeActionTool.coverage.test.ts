/**
 * 覆盖补测：`adapters/tool/lsp/lspCodeActionTool.ts`（只读代码操作查询）。
 *
 * LSP 端口为桩（不启语言服务器、不起子进程）：
 * - 参数校验：file 必填、工作区边界、line/character 1-based 整数；
 * - 区间解析：end_line / end_character 的合法值、0/小数/缺省回落；
 * - 查询：`codeActions` 可选缺失 ⇒ 空清单；kind 前缀过滤（点边界）；
 * - 渲染：kind / isPreferred、无编辑的命令操作、超长文本截断；
 * - LSP 抛错 ⇒ ok:false。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import type { LspCodeAction } from '../../../../src/contracts/ports/tool/lsp/lspCodeAction.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { LspRange } from '../../../../src/contracts/ports/tool/lsp/lspRange.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { LspCodeActionTool } from '../../../../src/kernel/adapters/tool/lsp/lspCodeActionTool.ts';

const MAX_RENDERED_TEXT = 400;

const callOf = (id: string, args: Record<string, unknown>): ToolCall => ({
  id,
  name: 'lsp_code_action',
  arguments: args,
});

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-n-lsp-'));
  roots.push(root);
  return root;
};

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

const contextOf = (workspaceRoot: string): ToolContext => ({ sessionId: 'sess-1', workspaceRoot });

class StubLsp implements LspPort {
  public readonly name = 'stub-lsp';
  public readonly calls: { readonly file: string; readonly range: LspRange }[] = [];
  public handler: ((file: string, range: LspRange) => Promise<readonly LspCodeAction[]>) | undefined =
    async () => [];

  public async definition(): Promise<readonly []> {
    return [];
  }

  public async references(): Promise<readonly []> {
    return [];
  }

  public async hover(): Promise<undefined> {
    return undefined;
  }

  public async codeActions(file: string, range: LspRange): Promise<readonly LspCodeAction[]> {
    this.calls.push({ file, range });
    const handler = this.handler;
    if (handler === undefined) throw new Error('codeActions handler missing');
    return handler(file, range);
  }

  public async shutdown(): Promise<void> {
    // 桩：无生命周期可收尾。
  }
}

class NoCodeActionLsp implements LspPort {
  public readonly name = 'no-code-action-lsp';

  public async definition(): Promise<readonly []> {
    return [];
  }

  public async references(): Promise<readonly []> {
    return [];
  }

  public async hover(): Promise<undefined> {
    return undefined;
  }

  public async shutdown(): Promise<void> {
    // 桩：无生命周期可收尾。
  }
}

const actionOf = (overrides: Partial<LspCodeAction> = {}): LspCodeAction => ({
  title: 'Fix it',
  kind: 'quickfix',
  isPreferred: false,
  edits: [],
  ...overrides,
});

test('lsp_code_action：定义与必填参数', () => {
  const tool = new LspCodeActionTool(new StubLsp());
  assert.equal(tool.definition.name, 'lsp_code_action');
  assert.deepEqual(tool.definition.parameters.required, ['file', 'line', 'character']);
});

test('lsp_code_action：file 必填 / 工作区越界 / line 与 character 校验', async () => {
  const root = await tempRoot();
  const tool = new LspCodeActionTool(new StubLsp());
  const cases: readonly { readonly args: Record<string, unknown>; readonly error: RegExp }[] = [
    { args: {}, error: /缺少文件参数: file/u },
    { args: { file: '   ', line: 1, character: 1 }, error: /缺少文件参数: file/u },
    { args: { file: '../outside.ts', line: 1, character: 1 }, error: /路径越界/u },
    { args: { file: 'src/a.ts', line: 0, character: 1 }, error: /line 必须是 >=1 的整数/u },
    { args: { file: 'src/a.ts', line: 1.5, character: 1 }, error: /line 必须是 >=1 的整数/u },
    { args: { file: 'src/a.ts', line: 'x', character: 1 }, error: /line 必须是 >=1 的整数/u },
    { args: { file: 'src/a.ts', line: 1, character: 0 }, error: /character 必须是 >=1 的整数/u },
    { args: { file: 'src/a.ts', line: 1 }, error: /character 必须是 >=1 的整数/u },
  ];
  for (const entry of cases) {
    const result = await tool.handle(callOf('lsp-0', entry.args), contextOf(root));
    assert.equal(result.ok, false, JSON.stringify(entry.args));
    assert.match(result.error ?? '', entry.error);
    assert.equal(result.callId, 'lsp-0');
  }
});

test('lsp_code_action：workspaceRoot 为空串时跳过边界校验', async () => {
  const lsp = new StubLsp();
  lsp.handler = async () => [];
  const tool = new LspCodeActionTool(lsp);
  const result = await tool.handle(
    callOf('lsp-1', { file: '../anywhere.ts', line: 2, character: 3 }),
    contextOf(''),
  );
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /未找到可用的代码操作/u);
  assert.deepEqual(lsp.calls, [
    {
      file: '../anywhere.ts',
      range: { start: { line: 2, character: 3 }, end: { line: 2, character: 4 } },
    },
  ]);
});

test('lsp_code_action：区间解析（end_line / end_character 合法值、0 与小数回落缺省）', async () => {
  const root = await tempRoot();
  const lsp = new StubLsp();
  lsp.handler = async () => [];
  const tool = new LspCodeActionTool(lsp);

  await tool.handle(
    callOf('lsp-2', { file: 'src/a.ts', line: 2, character: 3, end_line: 5, end_character: 7 }),
    contextOf(root),
  );
  await tool.handle(
    callOf('lsp-2b', { file: 'src/a.ts', line: 2, character: 3, end_line: 0, end_character: 0 }),
    contextOf(root),
  );
  await tool.handle(
    callOf('lsp-2c', { file: 'src/a.ts', line: 2, character: 3, end_line: 2.5, end_character: '7' }),
    contextOf(root),
  );
  const ranges = lsp.calls.map((call) => call.range);
  assert.deepEqual(ranges[0], {
    start: { line: 2, character: 3 },
    end: { line: 5, character: 7 },
  });
  assert.deepEqual(ranges[1], {
    start: { line: 2, character: 3 },
    end: { line: 2, character: 4 },
  });
  // end_line 小数非法 ⇒ 回落 start.line；end_character 数字串合法 ⇒ 采用。
  assert.deepEqual(ranges[2], {
    start: { line: 2, character: 3 },
    end: { line: 2, character: 7 },
  });
});

test('lsp_code_action：codeActions 未实现 / 返回空清单 ⇒ 未找到提示', async () => {
  const root = await tempRoot();
  const noMethod = new LspCodeActionTool(new NoCodeActionLsp());
  const missing = await noMethod.handle(
    callOf('lsp-3', { file: 'src/a.ts', line: 1, character: 1 }),
    contextOf(root),
  );
  assert.equal(missing.ok, true);
  assert.match(missing.output ?? '', /未找到可用的代码操作/u);

  const lsp = new StubLsp();
  lsp.handler = async () => [];
  const empty = await new LspCodeActionTool(lsp).handle(
    callOf('lsp-3b', { file: 'src/a.ts', line: 1, character: 1 }),
    contextOf(root),
  );
  assert.equal(empty.ok, true);
  assert.match(empty.output ?? '', /未找到可用的代码操作/u);
});

test('lsp_code_action：渲染 kind / preferred / 无编辑命令 / 超长文本截断', async () => {
  const root = await tempRoot();
  const lsp = new StubLsp();
  lsp.handler = async () => [
    actionOf({
      title: 'Fix it',
      kind: 'quickfix',
      isPreferred: true,
      edits: [
        {
          file: '/ws/a.ts',
          range: { start: { line: 2, character: 3 }, end: { line: 2, character: 4 } },
          newText: 'short',
        },
      ],
    }),
    actionOf({ title: 'Command only', kind: undefined, isPreferred: false, edits: [] }),
    actionOf({
      title: 'Long refactor',
      kind: 'refactor.extract',
      isPreferred: false,
      edits: [
        {
          file: '/ws/b.ts',
          range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } },
          newText: 'x'.repeat(MAX_RENDERED_TEXT + 1),
        },
      ],
    }),
  ];
  const result = await new LspCodeActionTool(lsp).handle(
    callOf('lsp-4', { file: 'src/a.ts', line: 2, character: 3 }),
    contextOf(root),
  );
  assert.equal(result.ok, true);
  const lines = (result.output ?? '').split('\n');
  assert.equal(lines[0], '- Fix it [quickfix] (preferred)');
  assert.equal(lines[1], '    /ws/a.ts:2:3: "short"');
  assert.equal(lines[2], '- Command only');
  assert.equal(lines[3], '    （该操作由命令实现，无文本编辑可预览）');
  assert.equal(lines[4], '- Long refactor [refactor.extract]');
  assert.ok(lines[5]?.includes('…（截断，原长 401）'));
  assert.ok(lines[5]?.startsWith('    /ws/b.ts:1:1: "'));
});

test('lsp_code_action：kind 前缀过滤（点边界、缺失 kind 不命中）', async () => {
  const root = await tempRoot();
  const lsp = new StubLsp();
  lsp.handler = async () => [
    actionOf({ title: 'exact', kind: 'quickfix' }),
    actionOf({ title: 'child', kind: 'quickfix.foo' }),
    actionOf({ title: 'lookalike', kind: 'quickfixbar' }),
    actionOf({ title: 'kindless', kind: undefined }),
    actionOf({ title: 'refactor-child', kind: 'refactor.extract' }),
    actionOf({ title: 'refactoring', kind: 'refactoring' }),
  ];
  const tool = new LspCodeActionTool(lsp);

  const quickfix = await tool.handle(
    callOf('lsp-5', { file: 'src/a.ts', line: 1, character: 1, kind: ' quickfix ' }),
    contextOf(root),
  );
  assert.match(quickfix.output ?? '', /- exact/u);
  assert.match(quickfix.output ?? '', /- child/u);
  assert.equal((quickfix.output ?? '').includes('lookalike'), false);
  assert.equal((quickfix.output ?? '').includes('kindless'), false);

  const refactor = await tool.handle(
    callOf('lsp-5b', { file: 'src/a.ts', line: 1, character: 1, kind: 'refactor' }),
    contextOf(root),
  );
  assert.match(refactor.output ?? '', /- refactor-child/u);
  assert.equal((refactor.output ?? '').includes('refactoring'), false);

  const none = await tool.handle(
    callOf('lsp-5c', { file: 'src/a.ts', line: 1, character: 1, kind: 'source' }),
    contextOf(root),
  );
  assert.equal(none.ok, true);
  assert.match(none.output ?? '', /未找到可用的代码操作/u);
});

test('lsp_code_action：LSP 抛错 ⇒ ok:false 带可读原因', async () => {
  const root = await tempRoot();
  const lsp = new StubLsp();
  lsp.handler = async () => {
    throw new Error('server crashed');
  };
  const result = await new LspCodeActionTool(lsp).handle(
    callOf('lsp-6', { file: 'src/a.ts', line: 1, character: 1 }),
    contextOf(root),
  );
  assert.equal(result.ok, false);
  assert.equal(result.callId, 'lsp-6');
  assert.match(result.error ?? '', /LSP 代码操作查询失败: server crashed/u);
});
