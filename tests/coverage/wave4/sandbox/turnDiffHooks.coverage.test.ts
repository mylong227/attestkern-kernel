/**
 * `TurnDiffHooks` 覆盖率补测（wave4 / sandbox）。
 *
 * 覆盖三条判定链：
 *  1. `classifyShell`：单文件删除 / 不可追踪变更 / 只读；
 *  2. pre 钩子：baseline 只读一次（同回合重复触碰不覆盖）、目录删除整回合失效；
 *  3. post 钩子：成功才记账；读不到写后内容一律 `invalidate`（不给不完整的 diff）。
 * 全部用真实临时工作区 + 内存记录器，不依赖 `TurnDiffTracker` 具体实现。
 */
import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { TurnDiffTrackerPort } from '../../../../src/contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolHookContext } from '../../../../src/contracts/ports/tool/toolHook/toolHookContext.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { ShellEffect } from '../../../../src/kernel/adapters/diff/turnDiffHooks/shellEffect.ts';
import {
  TRACKED_WRITE_TOOLS,
  TurnDiffHooks,
} from '../../../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { TempWorkspace } from './sandboxTestKit.ts';

const workspaces = new TempWorkspace();
const SESSION = 'sess-wave4-diff';

afterEach(() => {
  workspaces.cleanup();
});

/** 记录型 tracker：只实现端口消费面，调用序列即断言对象。 */
class RecordingTracker implements TurnDiffTrackerPort {
  public readonly recorded: { sessionId: string; path: string; before: string | null }[] = [];
  public readonly writes: { sessionId: string; path: string; after: string | null }[] = [];
  public readonly invalidated: string[] = [];
  private readonly baselines = new Map<string, string | null>();

  private static keyOf(sessionId: string, path: string): string {
    return `${sessionId}\u0000${path}`;
  }

  public hasBaseline(sessionId: string, path: string): boolean {
    return this.baselines.has(RecordingTracker.keyOf(sessionId, path));
  }

  public recordBaseline(sessionId: string, path: string, before: string | null): void {
    this.baselines.set(RecordingTracker.keyOf(sessionId, path), before);
    this.recorded.push({ sessionId, path, before });
  }

  public noteWrite(sessionId: string, path: string, after: string | null): void {
    this.writes.push({ sessionId, path, after });
  }

  public invalidate(sessionId: string): void {
    this.invalidated.push(sessionId);
  }

  public changedCount(): number {
    return this.writes.length;
  }

  public getUnifiedDiff(): string | undefined {
    return undefined;
  }

  public reset(): void {
    this.baselines.clear();
    this.recorded.length = 0;
    this.writes.length = 0;
    this.invalidated.length = 0;
  }
}

/** 构造钩子上下文（省略 args 时保持 exactOptionalPropertyTypes 合法）。 */
const contextOf = (toolName: string, args?: Record<string, unknown>): ToolHookContext =>
  args === undefined
    ? { sessionId: SESSION, toolName, target: '' }
    : { sessionId: SESSION, toolName, target: '', args };

/** 构造工具结果。 */
const resultOf = (ok: boolean): ToolResult => ({ callId: 'call-1', ok });

/** 建一个含钩子组的新实例。 */
const hooksOf = (tracker: TurnDiffTrackerPort, workspace: string): ReturnType<TurnDiffHooks['hooks']> =>
  new TurnDiffHooks(tracker, workspace).hooks();

test('classifyShell：空命令与只读命令', () => {
  assert.deepEqual(TurnDiffHooks.classifyShell(''), { kind: 'readonly' });
  assert.deepEqual(TurnDiffHooks.classifyShell('   '), { kind: 'readonly' });
  assert.deepEqual(TurnDiffHooks.classifyShell('ls -la'), { kind: 'readonly' });
  assert.deepEqual(TurnDiffHooks.classifyShell('node -v'), { kind: 'readonly' });
  assert.deepEqual(TurnDiffHooks.classifyShell('python -V'), { kind: 'readonly' });
});

test('classifyShell：脚本解释器与 PowerShell 写动词按 mutate 处理（2026-12-12 CR5）', () => {
  for (const command of [
    'powershell -NoProfile -Command "Remove-Item -Recurse -Force dist"',
    'pwsh -c "Set-Content -Path a.txt -Value x"',
    'bash ./scripts/build.sh',
    'sh -c "rm -rf build"',
    'ruby gen.rb',
    'perl -i -pe "s/a/b/" a.txt',
    'cargo build',
    'npm run build',
    'pnpm run generate',
    'make all',
    'mklink link target',
    'icacls a.txt /grant Everyone:F',
  ]) {
    assert.deepEqual(TurnDiffHooks.classifyShell(command), { kind: 'mutate' }, command);
  }
});

test('classifyShell：单目标删除识别（含引号、flag、独立 flag 组合）', () => {
  assert.deepEqual(TurnDiffHooks.classifyShell('del foo.txt'), { kind: 'delete', path: 'foo.txt' });
  assert.deepEqual(TurnDiffHooks.classifyShell('erase "a b.txt"'), {
    kind: 'delete',
    path: 'a b.txt',
  });
  assert.deepEqual(TurnDiffHooks.classifyShell("rm 'sub/x.txt'"), {
    kind: 'delete',
    path: 'sub/x.txt',
  });
  assert.deepEqual(TurnDiffHooks.classifyShell('rm -f x.txt'), { kind: 'delete', path: 'x.txt' });
  assert.deepEqual(TurnDiffHooks.classifyShell('rm ./x.txt'), { kind: 'delete', path: './x.txt' });
  assert.deepEqual(TurnDiffHooks.classifyShell('del /f /q a.txt'), {
    kind: 'delete',
    path: 'a.txt',
  });
});

test('classifyShell：多目标 / 通配符 / 目录递归删除归为不可追踪变更', () => {
  const cases = [
    'rm a.txt b.txt', 'rm -rf /', 'rm   ', 'del *', 'rmdir /s build', 'rd /s /q build',
    'rm x *.txt', 'rm x /tmp/y', 'del /s x', "del 'a b'", 'rm x;touch', 'rm x>y', 'rm "x$(echo y)"',
    'rm "x"y', 'rm x\nls', 'ls -la && npm test', 'ls\ncmd', 'node -e "run()"', 'python -c "run()"',
    'npm test', 'pnpm test', 'npx tool', 'yarn test', 'make', 'custom-command',
  ];
  for (const command of cases) {
    assert.deepEqual(TurnDiffHooks.classifyShell(command), { kind: 'mutate' }, command);
  }
});

test('classifyShell：复制/移动/重定向/VCS/包管理器/解释器都让整回合 diff 失效', () => {
  const cases = [
    'copy a.txt b.txt',
    'mv a.txt b.txt',
    'mkdir build',
    'touch marker',
    'tee log.txt',
    'echo hi > out.txt',
    'echo hi >> out.txt',
    'git checkout -- .',
    'git reset --hard',
    'npm install',
    'pnpm add left-pad',
    'yarn ci',
    'pip install requests',
    'pip3 install requests',
    'node scripts/build.js',
    'python tools/gen.py',
    'py gen.py',
  ];
  for (const command of cases) {
    const effect: ShellEffect = TurnDiffHooks.classifyShell(command);
    assert.deepEqual(effect, { kind: 'mutate' }, command);
  }
});

test('TRACKED_WRITE_TOOLS：从 FILE_WRITE_TOOL_NAMES 派生，排除多候选补丁', () => {
  assert.equal(TRACKED_WRITE_TOOLS.has(TOOL_NAMES.writeFile), true);
  assert.equal(TRACKED_WRITE_TOOLS.has(TOOL_NAMES.edit), true);
  assert.equal(TRACKED_WRITE_TOOLS.has(TOOL_NAMES.applyPatch), true);
  assert.equal(TRACKED_WRITE_TOOLS.has(TOOL_NAMES.patchCandidates), false);
  assert.equal(TRACKED_WRITE_TOOLS.has(TOOL_NAMES.readFile), false);
});

test('pre：shell 删除不存在的文件 ⇒ 记 null 基线（删除是 no-op）', async () => {
  const directory = workspaces.create('diff-pre-null');
  const tracker = new RecordingTracker();
  await hooksOf(tracker, directory).pre?.(contextOf(TOOL_NAMES.shell, { command: 'del nope.txt' }));
  assert.deepEqual(tracker.recorded, [{ sessionId: SESSION, path: 'nope.txt', before: null }]);
  assert.deepEqual(tracker.invalidated, []);
});

test('pre：shell 删除存在的文件 ⇒ 记真实内容基线', async () => {
  const directory = workspaces.create('diff-pre-file');
  workspaces.file(directory, 'gone.txt', 'old content');
  const tracker = new RecordingTracker();
  await hooksOf(tracker, directory).pre?.(contextOf(TOOL_NAMES.shell, { command: 'rm gone.txt' }));
  assert.deepEqual(tracker.recorded, [
    { sessionId: SESSION, path: 'gone.txt', before: 'old content' },
  ]);
});

test('pre：shell 删除目录 ⇒ 整回合 invalidate（目录删除无法用单文件 diff 表达）', async () => {
  const directory = workspaces.create('diff-pre-dir');
  mkdirSync(join(directory, 'build'));
  const tracker = new RecordingTracker();
  await hooksOf(tracker, directory).pre?.(contextOf(TOOL_NAMES.shell, { command: 'del build' }));
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.invalidated, [SESSION]);
});

test('pre：shell 只读与缺参命令不登记基线；不可追踪变更在执行前即失效', async () => {
  const directory = workspaces.create('diff-pre-noop');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.pre?.(contextOf(TOOL_NAMES.shell, { command: 'ls -la' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.shell));
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.invalidated, []);
  await hooks.pre?.(contextOf(TOOL_NAMES.shell, { command: 'npm install' }));
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.invalidated, [SESSION]);
});

test('混合工具仅在明确查询时保留差异，写入或未知动作撤销差异', async () => {
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, workspaces.create('diff-memory'));
  for (const context of [
    contextOf(TOOL_NAMES.scratchpad, { action: 'read' }),
    contextOf(TOOL_NAMES.workflowMemory, { action: 'recall' }),
    contextOf(TOOL_NAMES.memoryDirectory, { command: 'view' }),
  ]) {
    await hooks.pre?.(context);
    await hooks.post?.(context, resultOf(true));
  }
  assert.deepEqual(tracker.invalidated, []);
  await hooks.pre?.(contextOf(TOOL_NAMES.scratchpad, { action: 'clear' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.scratchpad, {}));
  assert.deepEqual(tracker.invalidated, [SESSION, SESSION]);
});

test('pre：写类工具首次触碰读基线；同回合重复触碰不覆盖（tracker 唯一事实源）', async () => {
  const directory = workspaces.create('diff-pre-write');
  workspaces.file(directory, 'a.ts', 'export const a = 1;\n');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.writeFile, { path: 'a.ts', content: 'new' });
  await hooks.pre?.(context);
  await hooks.pre?.(context);
  assert.deepEqual(tracker.recorded, [
    { sessionId: SESSION, path: 'a.ts', before: 'export const a = 1;\n' },
  ]);
  assert.equal(tracker.hasBaseline(SESSION, 'a.ts'), true);
});

test('pre：写类工具目标不存在记 null，非法写入、派生回合和其他不可追踪变更均撤销差异', async () => {
  const directory = workspaces.create('diff-pre-skip');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.pre?.(contextOf(TOOL_NAMES.edit, { path: 'missing.ts' }));
  assert.deepEqual(tracker.recorded, [{ sessionId: SESSION, path: 'missing.ts', before: null }]);
  tracker.reset();
  await hooks.pre?.(contextOf(TOOL_NAMES.readFile, { path: 'a.ts' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.writeFile));
  await hooks.pre?.(contextOf(TOOL_NAMES.writeFile, { path: '' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.writeFile, { path: 42 }));
  for (const tool of [TOOL_NAMES.patchCandidates, TOOL_NAMES.runWorkflow, TOOL_NAMES.runGoal,
    TOOL_NAMES.runPlan, TOOL_NAMES.subagent, TOOL_NAMES.runCode]) {
    await hooks.pre?.(contextOf(tool, { path: 'a.ts' }));
  }
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.invalidated, Array(9).fill(SESSION));
});

test('pre/post：apply_patch 走真实磁盘读写（before→after）', async () => {
  const directory = workspaces.create('diff-patch');
  workspaces.file(directory, 'b.ts', 'before\n');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.applyPatch, { patch: '--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-before\n+after\n' });
  await hooks.pre?.(context);
  workspaces.file(directory, 'b.ts', 'after\n');
  await hooks.post?.(context, { ...resultOf(true), writtenPaths: ['b.ts'] });
  assert.deepEqual(tracker.recorded, [{ sessionId: SESSION, path: 'b.ts', before: 'before\n' }]);
  assert.deepEqual(tracker.writes, [{ sessionId: SESSION, path: 'b.ts', after: 'after\n' }]);
});

test('post：单目标删除失败与不可追踪命令均 invalidate，只读命令不影响差异', async () => {
  const directory = workspaces.create('diff-post-shell');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'rm a.txt' }), resultOf(false));
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, [SESSION]);
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'copy a b' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'ls' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.shell), resultOf(true));
  assert.deepEqual(tracker.invalidated, [SESSION, SESSION]);
});

test('post：shell 删除成功且文件消失时，显式记录缺失', async () => {
  const directory = workspaces.create('diff-post-delete');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.shell, { command: 'del gone.txt' });
  workspaces.file(directory, 'gone.txt', 'before');
  await hooks.pre?.(context);
  unlinkSync(join(directory, 'gone.txt'));
  await hooks.post?.(context, resultOf(true));
  assert.deepEqual(tracker.writes, [{ sessionId: SESSION, path: 'gone.txt', after: null }]);
  assert.deepEqual(tracker.invalidated, []);
});

test('post：shell 删除后文件仍在 ⇒ 命令没按预期生效，整回合 invalidate', async () => {
  const directory = workspaces.create('diff-post-delete-kept');
  workspaces.file(directory, 'kept.txt', 'still here');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.shell, { command: 'rm kept.txt' });
  await hooks.pre?.(context);
  await hooks.post?.(context, resultOf(true));
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, [SESSION]);
});

test('post：write_file 取合并后的真实内容，缺失或非字符串内容不冒充空文件', async () => {
  const directory = workspaces.create('diff-post-write');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.writeFile, { path: 'new.ts', content: 'export const x = 1;\n' });
  await hooks.pre?.(context);
  workspaces.file(directory, 'new.ts', 'merged\n');
  await hooks.post?.(context, resultOf(true));
  for (const args of [
    { path: 'no-content.ts' }, { path: 'undefined.ts', content: undefined },
    { path: 'null.ts', content: null }, { path: 'number.ts', content: 42 },
  ]) await hooks.post?.(contextOf(TOOL_NAMES.writeFile, args), resultOf(true));
  assert.deepEqual(tracker.writes, [{ sessionId: SESSION, path: 'new.ts', after: 'merged\n' }]);
  assert.deepEqual(tracker.invalidated, Array(4).fill(SESSION));
});

test('post：声称已写入却读不到、读取异常、失败和缺路径均撤销差异', async () => {
  const directory = workspaces.create('diff-post-invalidate');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const missing = contextOf(TOOL_NAMES.applyPatch, { patch: '--- a/missing.ts\n+++ b/missing.ts\n@@ -0,0 +1 @@\n+x\n' });
  await hooks.pre?.(missing);
  await hooks.post?.(missing, { ...resultOf(true), writtenPaths: ['missing.ts'] });
  assert.deepEqual(tracker.invalidated, [SESSION]);
  tracker.reset();
  await hooks.post?.(contextOf(TOOL_NAMES.edit, { path: 'a.ts' }), resultOf(false));
  await hooks.post?.(contextOf(TOOL_NAMES.readFile, { path: 'a.ts' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.writeFile), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.writeFile, { path: '' }), resultOf(true));
  writeFileSync(join(directory, 'binary'), Buffer.from([0xff]));
  await hooks.pre?.(contextOf(TOOL_NAMES.edit, { path: 'binary' }));
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, Array(4).fill(SESSION));
});

test('CR3：delete 目标越界（盘符 / UNC / ..）按 mutate 处理，不读区外文件', async () => {
  for (const command of ['del C:\\Users\\x\\.ssh\\id_rsa', 'del \\\\srv\\share\\x', 'del ..\\..\\notes.txt', 'rm ../outside.txt']) {
    assert.deepEqual(TurnDiffHooks.classifyShell(command), { kind: 'mutate' }, command);
  }

  // 写类工具的参数路径越界时撤销追踪，不读盘。
  const tracker = new RecordingTracker();
  const workspace = workspaces.create('diff-escape');
  const hooks = hooksOf(tracker, workspace);
  await hooks.pre?.(contextOf('write_file', { path: '../evil.txt', content: 'x' }));
  assert.equal(tracker.recorded.length, 0, '越界路径不得读入基线');
});
