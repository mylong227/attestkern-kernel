/**
 * 覆盖补测：`git/checkpointTool.ts`、`git/rollbackTool.ts`、`verify/stackFrameParser.ts`、
 * `verify/turnCompletionGateFactory.ts`、`verify/postWriteDiagnosticsPort.ts`。
 *
 * 管理器 / 命令执行器 / 诊断取值全部为桩：不打快照、不跑测试、不连 LSP。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import {
  checkpointDefinition,
  CheckpointTool,
} from '../../../../src/kernel/adapters/tool/git/checkpointTool.ts';
import { rollbackDefinition, RollbackTool } from '../../../../src/kernel/adapters/tool/git/rollbackTool.ts';
import { StackFrameParser } from '../../../../src/kernel/adapters/tool/verify/stackFrameParser.ts';
import { TurnCompletionGateFactory } from '../../../../src/kernel/adapters/tool/verify/turnCompletionGateFactory.ts';
import { PostWriteDiagnosticsPort } from '../../../../src/kernel/adapters/tool/verify/postWriteDiagnosticsPort.ts';
import { RegistryToolPort } from '../../../../src/kernel/adapters/tool/registryToolPort.ts';
import type { CheckpointManagerPort } from '../../../../src/contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { CompletionGateContext } from '../../../../src/contracts/ports/runtime/completionGate/completionGateContext.ts';
import type { TestCommandRunner } from '../../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../src/contracts/ports/runtime/testRunOutcome.ts';
import type { LspDiagnosticReport } from '../../../../src/contracts/ports/tool/lsp/lspDiagnosticReport.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

const context: ToolContext = { sessionId: 'sess-misc', workspaceRoot: process.cwd() };
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: 'call-misc',
  name,
  arguments: args,
});

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-q-misc-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

class StubManager implements CheckpointManagerPort {
  public readonly snapshots: { sessionId: string; label: string }[] = [];
  public readonly rollbacks: { sessionId: string; label: string | undefined }[] = [];
  public rollbackError: unknown;

  public async snapshot(sessionId: string, label: string): Promise<{ label: string; eventCount: number; ts: string; hasFileSnapshot: boolean }> {
    this.snapshots.push({ sessionId, label });
    return { label, eventCount: 3, ts: '2026-01-01T00:00:00.000Z', hasFileSnapshot: false };
  }

  public async rollback(
    sessionId: string,
    label?: string,
  ): Promise<{ label: string; eventCount: number; ts: string; hasFileSnapshot: boolean }> {
    this.rollbacks.push({ sessionId, label });
    if (this.rollbackError !== undefined) throw this.rollbackError;
    return { label: label ?? 'latest', eventCount: 2, ts: '2026-01-01T00:00:00.000Z', hasFileSnapshot: false };
  }
}

test('checkpoint：label 缺失/空 ⇒ 失败；非法字符 ⇒ 失败并截断回显', async () => {
  const manager = new StubManager();
  const handler = CheckpointTool.makeCheckpointHandler(manager);
  for (const args of [{}, { label: '' }, { label: 42 }]) {
    const result = await handler(call('checkpoint', args), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'label 不能为空');
  }
  const invalid = await handler(call('checkpoint', { label: '../escape' }), context);
  assert.equal(invalid.ok, false);
  assert.match(String(invalid.error), /label 非法/);
  assert.match(String(invalid.error), /\.\.\/escape/);
  assert.equal(manager.snapshots.length, 0);
});

test('checkpoint：合法 label ⇒ 打快照并回显 label/事件数/时间戳', async () => {
  const manager = new StubManager();
  const result = await CheckpointTool.makeCheckpointHandler(manager)(call('checkpoint', { label: 'before-fix' }), context);
  assert.equal(result.ok, true);
  assert.equal(result.output, '已创建检查点 before-fix（3 事件，ts 2026-01-01T00:00:00.000Z）');
  assert.deepEqual(manager.snapshots, [{ sessionId: 'sess-misc', label: 'before-fix' }]);
});

test('rollback：字符串 label 透传；空/非字符串按「最近检查点」调用', async () => {
  const manager = new StubManager();
  const handler = RollbackTool.makeRollbackHandler(manager);
  const named = await handler(call('rollback', { label: 'before-fix' }), context);
  assert.equal(named.ok, true);
  assert.equal(named.output, '已回滚到检查点 before-fix（2 事件）');

  await handler(call('rollback', { label: '' }), context);
  await handler(call('rollback', {}), context);
  assert.deepEqual(manager.rollbacks.map((entry) => entry.label), ['before-fix', undefined, undefined]);
});

test('rollback：管理器抛错 ⇒ ok:false 且错误归一', async () => {
  const manager = new StubManager();
  manager.rollbackError = new Error('找不到检查点');
  const failed = await RollbackTool.makeRollbackHandler(manager)(call('rollback'), context);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, '找不到检查点');

  manager.rollbackError = 'plain failure';
  const plain = await RollbackTool.makeRollbackHandler(manager)(call('rollback'), context);
  assert.equal(plain.error, 'plain failure');
});

test('registerCheckpointTools：向注册表注册 checkpoint + rollback 两个工具', async () => {
  const manager = new StubManager();
  const registry = new RegistryToolPort();
  CheckpointTool.registerCheckpointTools(registry, manager);
  assert.deepEqual(
    registry.list().map((definition) => definition.name),
    [checkpointDefinition.name, rollbackDefinition.name],
  );
  const created = await registry.execute(call('checkpoint', { label: 'cp' }), context);
  assert.equal(created.ok, true, created.error);
  const rolled = await registry.execute(call('rollback', { label: 'cp' }), context);
  assert.equal(rolled.ok, true, rolled.error);
});

test('StackFrameParser：各语言栈帧归一为 file:line；ANSI/CRLF 清理', () => {
  const raw = [
    '\u001b[31m  File "/app/x.py", line 12, in test_x\u001b[0m',
    '  --> src/main.rs:12:5',
    '    at fn (/work/src/a.ts:12:34)',
    '    at src/b.ts:7:2',
    '    at com.Foo.bar(Foo.java:12)',
    '\t/app/x.go:12 +0x1f',
    'x.py:12: AssertionError',
    'at node:internal/x.js:1:1',
    'at /repo/node_modules/pkg/index.js:2:3',
    'at <anonymous>:1:1',
    'at new Promise (<anonymous>)',
    'at /work/src/a.ts:12:34\r',
  ].join('\n');
  assert.deepEqual(StackFrameParser.locate(raw), [
    '/app/x.py:12',
    'src/main.rs:12',
    '/work/src/a.ts:12',
    'src/b.ts:7',
    'Foo.java:12',
    '/app/x.go:12',
    'x.py:12',
  ]);
});

test('StackFrameParser：去重、上限（<=0 取 1）、空输入', () => {
  const raw = ['at src/a.ts:1:1', 'at src/a.ts:1:1', 'at src/b.ts:2:2', 'at src/c.ts:3:3'].join('\n');
  assert.deepEqual(StackFrameParser.locate(raw, 2), ['src/a.ts:1', 'src/b.ts:2']);
  assert.deepEqual(StackFrameParser.locate(raw, 0), ['src/a.ts:1']);
  assert.deepEqual(StackFrameParser.locate('no frames here'), []);
  assert.deepEqual(StackFrameParser.locate('at src/noext:1:1'), []);
  assert.deepEqual(StackFrameParser.locate('at src\\a.ts:9:1'), ['src/a.ts:9']);
});

const gateContextOf = (overrides: Partial<CompletionGateContext> = {}): CompletionGateContext =>
  ({
    workspaceRoot: process.cwd(),
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) },
    ...overrides,
  }) as CompletionGateContext;

test('TurnCompletionGateFactory：tools.lastFailure 是函数 ⇒ status 闸门（绑定 this 调用）', async () => {
  const owner = {
    marker: 'bound',
    lastFailure(sessionId: string): Promise<string | undefined> {
      return Promise.resolve(`${this.marker}:${sessionId}`);
    },
  };
  const gate = TurnCompletionGateFactory.of(gateContextOf({ tools: owner as never }), {} as TestCommandRunner);
  assert.equal(gate?.kind, 'status');
  assert.equal(await gate?.verify('s1'), 'bound:s1');
});

test('TurnCompletionGateFactory：未启用自验证 / 探测不到命令 ⇒ 不设闸门', async () => {
  const root = await tempRoot();
  assert.equal(TurnCompletionGateFactory.of(gateContextOf(), {} as TestCommandRunner), undefined);
  assert.equal(
    TurnCompletionGateFactory.of(gateContextOf({ selfVerify: { enabled: false } }), {} as TestCommandRunner),
    undefined,
  );
  assert.equal(
    TurnCompletionGateFactory.of(
      gateContextOf({ workspaceRoot: root, selfVerify: { enabled: true } }),
      {} as TestCommandRunner,
    ),
    undefined,
    '空工作区无测试证据',
  );
});

test('TurnCompletionGateFactory：显式命令 ⇒ turn-end 闸门；verify 经受控 runner 执行', async () => {
  const calls: unknown[][] = [];
  const runner: TestCommandRunner = {
    run: (...args: unknown[]): Promise<TestRunOutcome> => {
      calls.push(args);
      const attemptId = args[6];
      assert.ok(typeof attemptId === 'string' && attemptId.length > 0);
      return Promise.resolve({ exitCode: 0, timedOut: false, output: '# tests 5\n# pass 5\n', attemptId });
    },
  };
  const root = await tempRoot();
  const gate = TurnCompletionGateFactory.of(
    gateContextOf({
      workspaceRoot: root,
      selfVerify: { enabled: true, command: 'npm test', timeoutMs: 1234, maxOutputBytes: 99, maxDigestLines: 7 },
    }),
    runner,
  );
  assert.equal(gate?.kind, 'turn-end');
  const verdict = await gate?.verify('sess', undefined);
  assert.equal(verdict, undefined);
  assert.deepEqual(calls[0]?.slice(0, 5), ['npm test', root, 1234, 99, 'sess']);
});

test('PostWriteDiagnosticsPort：list / listDirect / unregister 透传与缺省回落', () => {
  const definitions: readonly ToolDefinition[] = [
    { name: 'write_file', description: 'w', parameters: { type: 'object', properties: {} } },
  ];
  const inner = {
    name: 'inner',
    list: () => definitions,
    execute: () => Promise.resolve({ callId: '', ok: true }),
  } as ToolPort;
  const port = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.resolve({ file: '', diagnostics: [], status: 'fresh' }),
    shouldCheck: () => false,
  });
  assert.equal(port.name, 'inner');
  assert.deepEqual(port.list(), definitions);
  assert.deepEqual(port.listDirect(), definitions, '内层未实现 listDirect 时回落 list');
  assert.equal(port.unregister('x'), false, '内层未实现 unregister 时返回 false');

  // 内层实现了可选通道 ⇒ 直接透传（不回落）。
  const withOptionals = {
    name: 'inner',
    list: () => definitions,
    listDirect: () => [],
    unregister: () => true,
    execute: () => Promise.resolve({ callId: '', ok: true }),
  } as unknown as ToolPort;
  const passthrough = new PostWriteDiagnosticsPort(withOptionals, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.resolve({ file: '', diagnostics: [], status: 'fresh' }),
    shouldCheck: () => false,
  });
  assert.deepEqual(passthrough.listDirect(), []);
  assert.equal(passthrough.unregister('x'), true);
});

test('PostWriteDiagnosticsPort：内层失败 / 不触发检查 ⇒ 原样返回', async () => {
  const failed: ToolPort = {
    name: 'failed',
    list: () => [],
    execute: () => Promise.resolve({ callId: 'c', ok: false, error: 'bad' }),
  };
  let checked = 0;
  const failedPort = new PostWriteDiagnosticsPort(failed, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.resolve({ file: '', diagnostics: [], status: 'fresh' }),
    shouldCheck: () => {
      checked += 1;
      return true;
    },
  });
  assert.deepEqual(await failedPort.execute(call(TOOL_NAMES.writeFile, { path: 'a.ts', content: 'x' }), context), {
    callId: 'c',
    ok: false,
    error: 'bad',
  });
  assert.equal(checked, 0);

  const inner: ToolPort = {
    name: 'inner',
    list: () => [],
    execute: () => Promise.resolve({ callId: 'c', ok: true }),
  };
  const skip = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.resolve({ file: '', diagnostics: [], status: 'fresh' }),
    shouldCheck: () => false,
  });
  assert.deepEqual(await skip.execute(call(TOOL_NAMES.writeFile, { path: 'a.ts' }), context), {
    callId: 'c',
    ok: true,
  });
});

const reportOf = (overrides: Partial<LspDiagnosticReport> = {}): LspDiagnosticReport => ({
  file: '/work/a.ts',
  diagnostics: [],
  status: 'fresh',
  ...overrides,
});

const diagnostic = {
  file: '/work/a.ts',
  range: { start: { line: 1, character: 2 }, end: { line: 1, character: 3 } },
  severity: 'error' as const,
  message: '类型错误',
};

test('PostWriteDiagnosticsPort：写源码 + error 级诊断 ⇒ 追加诊断段（无原 output 时仅诊断段）', async () => {
  const inner: ToolPort = {
    name: 'inner',
    list: () => [],
    execute: () => Promise.resolve({ callId: 'c', ok: true }),
  };
  const seen: string[] = [];
  const port = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: (file) => {
      seen.push(file);
      return Promise.resolve(reportOf({ file, diagnostics: [diagnostic] }));
    },
    shouldCheck: (name, args) => name === TOOL_NAMES.writeFile && args['path'] === 'a.ts',
  });
  const result = await port.execute(call(TOOL_NAMES.writeFile, { path: 'a.ts' }), context);
  assert.equal(result.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0], join(process.cwd(), 'a.ts'));
  assert.match(String(result.output), /^\[写后诊断\]/);
  assert.match(String(result.output), /类型错误/);

  // 有原 output：追加在空行之后。
  const withOutput: ToolPort = { ...inner, execute: () => Promise.resolve({ callId: 'c', ok: true, output: 'written' }) };
  const appended = await new PostWriteDiagnosticsPort(withOutput, {
    workspaceRoot: process.cwd(),
    diagnostics: (file) => Promise.resolve(reportOf({ file, diagnostics: [diagnostic] })),
    shouldCheck: () => true,
  }).execute(call(TOOL_NAMES.writeFile, { path: 'a.ts' }), context);
  assert.match(String(appended.output), /^written\n\n\[写后诊断\]/);
});

test('PostWriteDiagnosticsPort：warning / stale / 取数失败 / 非源码目标 ⇒ 不回灌', async () => {
  const inner: ToolPort = {
    name: 'inner',
    list: () => [],
    execute: () => Promise.resolve({ callId: 'c', ok: true, output: 'written' }),
  };
  const reports: LspDiagnosticReport[] = [
    reportOf({ diagnostics: [{ ...diagnostic, severity: 'warning' }] }),
    reportOf({ status: 'stale', diagnostics: [diagnostic] }),
  ];
  let index = 0;
  const port = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.resolve(reports[index++] ?? reportOf()),
    shouldCheck: () => true,
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await port.execute(call(TOOL_NAMES.writeFile, { path: 'a.ts' }), context);
    assert.equal(result.output, 'written');
  }

  const throwing = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: () => Promise.reject(new Error('lsp down')),
    shouldCheck: () => true,
  });
  assert.equal((await throwing.execute(call(TOOL_NAMES.writeFile, { path: 'a.ts' }), context)).output, 'written');

  // 非源码扩展名：targetsOf 过滤后无目标 ⇒ 不取诊断。
  let diagnosticsCalls = 0;
  const nonSource = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: () => {
      diagnosticsCalls += 1;
      return Promise.resolve(reportOf());
    },
    shouldCheck: () => true,
  });
  await nonSource.execute(call(TOOL_NAMES.writeFile, { path: 'README.md' }), context);
  assert.equal(diagnosticsCalls, 0);
});

test('PostWriteDiagnosticsPort：多文件补丁最多检查 3 个文件', async () => {
  const inner: ToolPort = {
    name: 'inner',
    list: () => [],
    execute: () => Promise.resolve({ callId: 'c', ok: true }),
  };
  const patch = Array.from({ length: 5 }, (_, index) =>
    [`--- a/src/f${String(index)}.ts`, `+++ b/src/f${String(index)}.ts`, '@@ -1,1 +1,1 @@', '-a', '+b'].join('\n'),
  ).join('\n');
  const seen: string[] = [];
  const port = new PostWriteDiagnosticsPort(inner, {
    workspaceRoot: process.cwd(),
    diagnostics: (file) => {
      seen.push(file);
      return Promise.resolve(reportOf({ file }));
    },
    shouldCheck: () => true,
  });
  await port.execute(call(TOOL_NAMES.applyPatch, { patch }), context);
  assert.equal(seen.length, 3);
});
