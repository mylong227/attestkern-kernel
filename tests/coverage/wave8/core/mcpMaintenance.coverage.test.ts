/**
 * wave8 / core：MCP serve 装配器 / 临时目录清扫 / 长任务自检的兜底路径。
 *
 * 外部能力全部注入：
 * - `node:readline` 换成「只记录 line 监听器」的桩，避免真实 stdin；
 * - `process.stdin` 用属性桩替换（readable + on 记录），EOF 由桩触发；
 * - `node:fs` 的 rmSync/unlinkSync 可控抛错，复现「扫描后被别人删掉/删失败」；
 * - 长任务自检的沙箱物化与验证器均用 spy 注入，**不跑子进程**。
 * 临时目录前缀 `attestkern-cov-aa-`。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  removeCode: '' as string,
  defaultTmpDir: undefined as string | undefined,
}));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return {
    ...actual,
    tmpdir: (): string => hooks.defaultTmpDir ?? actual.tmpdir(),
  };
});

vi.mock('node:readline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:readline')>();
  return {
    ...actual,
    createInterface: (): { on: (event: string, handler: (line: string) => void) => void } => ({
      on: () => undefined,
    }),
  };
});

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    rmSync: (path: string, options?: { readonly recursive?: boolean; readonly force?: boolean }): void => {
      if (hooks.removeCode !== '') throw Object.assign(new Error('remove denied'), { code: hooks.removeCode });
      actual.rmSync(path, options);
    },
    unlinkSync: (path: string): void => {
      if (hooks.removeCode !== '') throw Object.assign(new Error('remove denied'), { code: hooks.removeCode });
      actual.unlinkSync(path);
    },
  };
});

import { McpServeRunner } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';
import { mcpSdkProbe } from '../../../../src/protocols/mcpBridge/mcpSdkProbe.ts';
import { TmpSweep } from '../../../../src/kernel/maintenance/tmpSweep.ts';
import { longTaskSelfCheck } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSelfCheck.ts';
import { LongTaskSandbox } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSandbox.ts';
import { LongTaskVerify } from '../../../../src/kernel/eval/longTaskCatalog/longTaskVerify.ts';
import type { LongTaskSpec } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';
import type { McpServeOptions } from '../../../../src/protocols/mcpBridge/mcpServeRunner.ts';
import type { ToolGateLike } from '../../../../src/protocols/mcpBridge/gatedToolPort/toolGateLike.ts';

/** 放行门禁桩（`McpServeOptions.gate` 现在必填）。 */
const allowGate: ToolGateLike = { gate: async () => undefined };

/** 等待异步装配链（probe → serveSdk → onSelect）走完。 */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await new Promise<void>((resolveTick) => setTimeout(resolveTick, 1));
};

let root: string;
let exitSpy: { mockRestore: () => void; readonly mock: { readonly calls: readonly unknown[][] } } | undefined;
let stdinSpy: { mockRestore: () => void } | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-maint-'));
  hooks.removeCode = '';
});

afterEach(() => {
  hooks.removeCode = '';
  exitSpy?.mockRestore();
  stdinSpy?.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

test('McpServeRunner：SDK 不可用且未注入 fallback 工厂 ⇒ 走 stdio 内置实现并接 EOF 收场', async () => {
  const stdinHandlers = new Map<string, () => void>();
  const fakeStdin = {
    readable: true,
    on: (event: string, handler: () => void): void => {
      stdinHandlers.set(event, handler);
    },
  };
  stdinSpy = vi.spyOn(process, 'stdin', 'get').mockReturnValue(fakeStdin as never);
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  const written: string[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: false, reason: undefined }) as never,
    write: (text) => written.push(text),
  });
  const selections: string[] = [];
  const running = runner.run(
    {
      tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-aa' } as never,
      gate: allowGate,
      protocol: 'v2',
    },
    (result) => selections.push(`${result.mode}:${result.detail}`),
  );
  await settle();
  assert.equal(selections.length, 1);
  assert.ok(selections[0]?.startsWith('fallback:'));
  assert.ok(written.some((text) => text.includes('回落内置实现')));
  assert.ok(stdinHandlers.has('end'), 'stdio 服务必须监听 stdin end');
  stdinHandlers.get('end')?.();
  assert.equal(exitSpy.mock.calls.length, 1, 'EOF ⇒ 进程按 stdio 服务端契约收场');
  void running;
});

test('McpServeRunner：probe 无 reason / 无 version ⇒ 文案用占位符（不输出 undefined）', async () => {
  const written: string[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: false }) as never,
    createFallbackServer: () => undefined,
    write: (text) => written.push(text),
  });
  const selections: string[] = [];
  const running = runner.run(
    {
      tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-aa' } as never,
      gate: allowGate,
    },
    (result) => selections.push(result.detail),
  );
  await settle();
  assert.match(selections[0] ?? '', /未知原因/u);
  assert.ok(written[0]?.includes('未知原因'));
  void running;
});

test('McpServeRunner：v2 显式 + probe 无协议版本 ⇒ custom-v2 详情用未知版本占位', async () => {
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: true, version: undefined }) as never,
    createFallbackServer: () => undefined,
  });
  const selections: string[] = [];
  const running = runner.run(
    {
      tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-aa' } as never,
      gate: allowGate,
      protocol: 'v2',
    },
    (result) => selections.push(`${result.mode}:${result.detail}`),
  );
  await settle();
  assert.ok(selections[0]?.includes('未知版本'));
  void running;
});

test('McpServeRunner：SDK 原生支持现代协议 ⇒ 走 SDK 并如实上报实际协议版本', async () => {
  const calls: unknown[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: true, supportedProtocolVersions: ['2026-07-28'] }) as never,
    createSdkServer: async (tools, info, sessionId) => {
      calls.push({ tools, info, sessionId });
    },
  });
  const selections: string[] = [];
  const running = runner.run(
    {
      tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-aa' } as never,
      gate: allowGate,
    },
    (result) => selections.push(`${result.mode}:${result.protocolVersions.join(',')}:${result.detail}`),
  );
  await settle();
  assert.ok(selections[0]?.startsWith('sdk:2026-07-28:'));
  assert.ok(selections[0]?.includes('未知版本'), 'probe 未给 version 时文案必须用占位符');
  assert.equal(calls.length, 1);
  void running;
});

test('McpServeRunner：SDK 可用但不支持现代协议 ⇒ auto 回落 custom-v2（版本缺省用占位符）', async () => {
  const written: string[] = [];
  const runner = new McpServeRunner({
    host: testHost,
    probe: async () => ({ available: true }) as never,
    createFallbackServer: () => undefined,
    write: (text) => written.push(text),
  });
  const selections: string[] = [];
  const running = runner.run(
    {
      tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-aa' } as never,
      gate: allowGate,
    },
    (result) => selections.push(`${result.mode}:${result.detail}`),
  );
  await settle();
  assert.ok(selections[0]?.startsWith('custom-v2:'));
  assert.ok(selections[0]?.includes('未知版本'));
  assert.ok(written.some((text) => text.includes('改用内置最新版实现')));
  void running;
});

test('McpServeRunner：未注入 probe ⇒ 走缺省探测；回退路径把 skills/tasks/cta/inputRequired 原样透传', async () => {
  const check = vi.spyOn(mcpSdkProbe, 'check').mockResolvedValue({ available: false, reason: 'no-sdk' } as never);
  const captured: McpServeOptions[] = [];
  try {
    const runner = new McpServeRunner({
      host: testHost,
      createFallbackServer: (options) => {
        captured.push(options);
      },
    });
    const selections: string[] = [];
    const running = runner.run(
      {
        tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
        context: { sessionId: 'sess-aa' } as never,
        gate: allowGate,
        inputRequired: { ask: async () => undefined } as never,
        skills: [] as never,
        tasks: [] as never,
        cta: {} as never,
      },
      (result) => selections.push(result.mode),
    );
    await settle();
    assert.equal(check.mock.calls.length, 1, '缺省探测必须被调用');
    assert.equal(selections[0], 'fallback');
    assert.ok(captured[0]?.inputRequired !== undefined);
    assert.ok(captured[0]?.skills !== undefined);
    assert.ok(captured[0]?.tasks !== undefined);
    assert.ok(captured[0]?.cta !== undefined);
    void running;
  } finally {
    check.mockRestore();
  }
});

test('TmpSweep：匹配条目在删除前被别人删掉（ENOENT）⇒ 计为已达成，不算失败', () => {
  const dir = join(root, 'tmp');
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'attestkern-cov-aa-gone');
  writeFileSync(entry, 'x');
  const old = new Date(Date.now() - 60_000);
  utimesSync(entry, old, old);
  hooks.removeCode = 'ENOENT';
  const report = TmpSweep.run({ tmpDir: dir, olderThanMs: 1, now: Date.now() });
  assert.equal(report.removed, 1);
  assert.equal(report.errors.length, 0);
  assert.deepEqual(report.skipped, []);
});

test('TmpSweep：删除失败（非 ENOENT）⇒ 如实进 skipped + errors，不让调用方以为清干净了', () => {
  const dir = join(root, 'tmp-fail');
  mkdirSync(dir, { recursive: true });
  const fileEntry = join(dir, 'attestkern-cov-aa-file');
  writeFileSync(fileEntry, 'x');
  const dirEntry = join(dir, 'attestkern-cov-aa-dir');
  mkdirSync(dirEntry);
  const old = new Date(Date.now() - 60_000);
  utimesSync(fileEntry, old, old);
  utimesSync(dirEntry, old, old);
  hooks.removeCode = 'EPERM';
  const report = TmpSweep.run({ tmpDir: dir, olderThanMs: 1, now: Date.now() });
  assert.equal(report.removed, 0);
  assert.equal(report.errors.length, 2);
  assert.equal(report.skipped.length, 2);
  assert.match(report.errors[0] ?? '', /删除失败/u);
});

test('TmpSweep：目录不存在 ⇒ 扫描 0 并带可读错误（不抛）', () => {
  const report = TmpSweep.run({ tmpDir: join(root, 'no-such-dir') });
  assert.equal(report.scanned, 0);
  assert.equal(report.errors.length, 1);
  assert.match(report.errors[0] ?? '', /无法读取临时目录/u);
});

test('TmpSweep：缺省 tmpDir/now/olderThanMs/dryRun 全部走默认值（dry-run 不删）', () => {
  const defaultTmp = join(root, 'tmp-default');
  mkdirSync(defaultTmp, { recursive: true });
  const entry = join(defaultTmp, 'attestkern-cov-aa-default');
  writeFileSync(entry, 'x');
  const old = new Date(Date.now() - 60_000);
  utimesSync(entry, old, old);
  hooks.defaultTmpDir = defaultTmp;
  try {
    const report = TmpSweep.run({ dryRun: true, olderThanMs: 1 });
    assert.equal(report.dryRun, true);
    assert.equal(report.removed, 0);
    assert.equal(report.matched.length, 1);
    assert.equal(report.scanned, 1);
  } finally {
    hooks.defaultTmpDir = undefined;
  }
});

/** 最小任务规格。 */
const specOf = (extra: Partial<LongTaskSpec> = {}): LongTaskSpec => ({
  id: 'task-aa',
  prompt: '做点什么',
  repo: 'fixture-aa',
  verifyCommand: 'node verify.mjs',
  expectedFiles: ['out/result.json'],
  timeoutMs: 180_000,
  maxTokens: 100_000,
  tier: 'L1',
  ...extra,
});

/** 准备 tasksDir：目录形参考解 + README + 验证器 + fixture。 */
const prepareTasks = (tasksDir: string): void => {
  mkdirSync(join(tasksDir, 'solutions', 'task-aa'), { recursive: true });
  writeFileSync(join(tasksDir, 'solutions', 'task-aa', 'index.js'), 'module.exports = {};\n');
  writeFileSync(join(tasksDir, 'solutions', 'task-aa.README.md'), '# 参考解\n');
  mkdirSync(join(tasksDir, 'verifiers'), { recursive: true });
  writeFileSync(join(tasksDir, 'verifiers', 'task-aa.mjs'), 'process.exit(0);\n');
  mkdirSync(join(tasksDir, 'fixtures', 'fixture-aa'), { recursive: true });
  writeFileSync(join(tasksDir, 'fixtures', 'fixture-aa', 'base.txt'), 'base\n');
};

test('LongTaskSelfCheck：参考解未通过验证器 ⇒ ok=false 且详情带 exit 码（验证器由桩注入）', async () => {
  const tasksDir = join(root, 'tasks');
  prepareTasks(tasksDir);
  const workspace = join(root, 'work-verify');
  const sandboxSpy = vi.spyOn(LongTaskSandbox.prototype, 'build').mockReturnValue({ dir: workspace } as never);
  mkdirSync(workspace, { recursive: true });
  const verifySpy = vi.spyOn(LongTaskVerify, 'run').mockResolvedValue({
    ok: false,
    exitCode: 3,
    output: 'verifier exploded',
    timedOut: false,
  } as never);
  try {
    const report = await longTaskSelfCheck.run({
      specs: [specOf()],
      tasksDir,
      rootDir: join(root, 'runs'),
    });
    assert.equal(report.ok, false);
    assert.match(report.items[0]?.detail ?? '', /exit=3/u);
    assert.match(report.items[0]?.detail ?? '', /verifier exploded/u);
  } finally {
    verifySpy.mockRestore();
    sandboxSpy.mockRestore();
  }
});

test('LongTaskSelfCheck：验证通过但缺 expectedFiles ⇒ ok=false 且列出缺哪个文件', async () => {
  const tasksDir = join(root, 'tasks-missing');
  prepareTasks(tasksDir);
  const workspace = join(root, 'work-missing');
  mkdirSync(workspace, { recursive: true });
  const sandboxSpy = vi.spyOn(LongTaskSandbox.prototype, 'build').mockReturnValue({ dir: workspace } as never);
  const verifySpy = vi.spyOn(LongTaskVerify, 'run').mockResolvedValue({
    ok: true,
    exitCode: 0,
    output: '',
    timedOut: false,
  } as never);
  try {
    const report = await longTaskSelfCheck.run({
      specs: [specOf({ expectedFiles: ['out/result.json'] })],
      tasksDir,
      rootDir: join(root, 'runs-missing'),
    });
    assert.equal(report.ok, false);
    assert.match(report.items[0]?.detail ?? '', /缺少文件：out\/result\.json/u);
  } finally {
    verifySpy.mockRestore();
    sandboxSpy.mockRestore();
  }
});

test('LongTaskSelfCheck：单文件参考解（solutions/<id>.js）覆盖到 src/index.js', async () => {
  const tasksDir = join(root, 'tasks-file');
  mkdirSync(join(tasksDir, 'solutions'), { recursive: true });
  writeFileSync(join(tasksDir, 'solutions', 'task-aa.js'), 'module.exports = {};\n');
  writeFileSync(join(tasksDir, 'solutions', 'task-aa.README.md'), '# 参考解\n');
  mkdirSync(join(tasksDir, 'verifiers'), { recursive: true });
  writeFileSync(join(tasksDir, 'verifiers', 'task-aa.mjs'), 'process.exit(0);\n');
  mkdirSync(join(tasksDir, 'fixtures', 'fixture-aa'), { recursive: true });
  const workspace = join(root, 'work-file');
  mkdirSync(join(workspace, 'src'), { recursive: true });
  const sandboxSpy = vi.spyOn(LongTaskSandbox.prototype, 'build').mockReturnValue({ dir: workspace } as never);
  const verifySpy = vi.spyOn(LongTaskVerify, 'run').mockResolvedValue({
    ok: true,
    exitCode: 0,
    output: '',
    timedOut: false,
  } as never);
  try {
    const report = await longTaskSelfCheck.run({
      specs: [specOf({ expectedFiles: [] })],
      tasksDir,
      rootDir: join(root, 'runs-file'),
    });
    assert.equal(report.ok, true, report.items[0]?.detail);
  } finally {
    verifySpy.mockRestore();
    sandboxSpy.mockRestore();
  }
});
