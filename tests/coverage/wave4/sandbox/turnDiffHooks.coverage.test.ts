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
import { mkdirSync } from 'node:fs';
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
  public readonly writes: { sessionId: string; path: string; after: string }[] = [];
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

  public noteWrite(sessionId: string, path: string, after: string): void {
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
  assert.deepEqual(TurnDiffHooks.classifyShell('del /f /q a.txt'), {
    kind: 'delete',
    path: 'a.txt',
  });
});

test('classifyShell：多目标 / 通配符 / 目录递归删除归为不可追踪变更', () => {
  const cases = ['rm a.txt b.txt', 'rm -rf /', 'rm   ', 'del *', 'rmdir /s build', 'rd /s /q build'];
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

test('pre：shell 只读/不可追踪变更与缺参命令不登记基线', async () => {
  const directory = workspaces.create('diff-pre-noop');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.pre?.(contextOf(TOOL_NAMES.shell, { command: 'ls -la' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.shell, { command: 'npm install' }));
  await hooks.pre?.(contextOf(TOOL_NAMES.shell));
  assert.deepEqual(tracker.recorded, []);
  assert.deepEqual(tracker.invalidated, []);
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

test('pre：写类工具目标不存在 ⇒ 记 null；非追踪工具/非法 path/缺 args 一律跳过', async () => {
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
  await hooks.pre?.(contextOf(TOOL_NAMES.patchCandidates, { path: 'a.ts' }));
  assert.deepEqual(tracker.recorded, []);
});

test('pre/post：apply_patch 走真实磁盘读写（before→after）', async () => {
  const directory = workspaces.create('diff-patch');
  workspaces.file(directory, 'b.ts', 'before\n');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  const context = contextOf(TOOL_NAMES.applyPatch, { path: 'b.ts' });
  await hooks.pre?.(context);
  workspaces.file(directory, 'b.ts', 'after\n');
  await hooks.post?.(context, resultOf(true));
  assert.deepEqual(tracker.recorded, [{ sessionId: SESSION, path: 'b.ts', before: 'before\n' }]);
  assert.deepEqual(tracker.writes, [{ sessionId: SESSION, path: 'b.ts', after: 'after\n' }]);
});

test('post：shell 失败不记账；mutate 成功 ⇒ invalidate', async () => {
  const directory = workspaces.create('diff-post-shell');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'rm a.txt' }), resultOf(false));
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, []);
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'copy a b' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.shell, { command: 'ls' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.shell), resultOf(true));
  assert.deepEqual(tracker.invalidated, [SESSION]);
});

test('post：shell 删除成功且文件消失 ⇒ 以空内容表达删除', async () => {
  const directory = workspaces.create('diff-post-delete');
  const tracker = new RecordingTracker();
  await hooksOf(tracker, directory).post?.(
    contextOf(TOOL_NAMES.shell, { command: 'del gone.txt' }),
    resultOf(true),
  );
  assert.deepEqual(tracker.writes, [{ sessionId: SESSION, path: 'gone.txt', after: '' }]);
  assert.deepEqual(tracker.invalidated, []);
});

test('post：shell 删除后文件仍在 ⇒ 命令没按预期生效，整回合 invalidate', async () => {
  const directory = workspaces.create('diff-post-delete-kept');
  workspaces.file(directory, 'kept.txt', 'still here');
  const tracker = new RecordingTracker();
  await hooksOf(tracker, directory).post?.(
    contextOf(TOOL_NAMES.shell, { command: 'rm kept.txt' }),
    resultOf(true),
  );
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, [SESSION]);
});

test('post：write_file 直接用入参内容，不读盘；非字符串内容 String() 归一', async () => {
  const directory = workspaces.create('diff-post-write');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.post?.(
    contextOf(TOOL_NAMES.writeFile, { path: 'new.ts', content: 'export const x = 1;\n' }),
    resultOf(true),
  );
  await hooks.post?.(contextOf(TOOL_NAMES.writeFile, { path: 'no-content.ts' }), resultOf(true));
  await hooks.post?.(
    contextOf(TOOL_NAMES.writeFile, { path: 'explicit-undefined.ts', content: undefined }),
    resultOf(true),
  );
  await hooks.post?.(
    contextOf(TOOL_NAMES.writeFile, { path: 'null-content.ts', content: null }),
    resultOf(true),
  );
  await hooks.post?.(
    contextOf(TOOL_NAMES.writeFile, { path: 'number.ts', content: 42 }),
    resultOf(true),
  );
  assert.deepEqual(tracker.writes, [
    { sessionId: SESSION, path: 'new.ts', after: 'export const x = 1;\n' },
    { sessionId: SESSION, path: 'no-content.ts', after: '' },
    { sessionId: SESSION, path: 'explicit-undefined.ts', after: '' },
    { sessionId: SESSION, path: 'null-content.ts', after: '' },
    { sessionId: SESSION, path: 'number.ts', after: '42' },
  ]);
  assert.deepEqual(tracker.invalidated, []);
});

test('post：写后读不到内容（apply_patch 删除了文件）⇒ invalidate；失败/非追踪/缺 path 跳过', async () => {
  const directory = workspaces.create('diff-post-invalidate');
  const tracker = new RecordingTracker();
  const hooks = hooksOf(tracker, directory);
  await hooks.post?.(contextOf(TOOL_NAMES.applyPatch, { path: 'missing.ts' }), resultOf(true));
  assert.deepEqual(tracker.invalidated, [SESSION]);
  tracker.reset();
  await hooks.post?.(contextOf(TOOL_NAMES.edit, { path: 'a.ts' }), resultOf(false));
  await hooks.post?.(contextOf(TOOL_NAMES.readFile, { path: 'a.ts' }), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.writeFile), resultOf(true));
  await hooks.post?.(contextOf(TOOL_NAMES.writeFile, { path: '' }), resultOf(true));
  assert.deepEqual(tracker.writes, []);
  assert.deepEqual(tracker.invalidated, []);
});

test('CR3：delete 目标越界（盘符 / UNC / ..）按 mutate 处理，不读区外文件', async () => {
  for (const command of ['del C:\\Users\\x\\.ssh\\id_rsa', 'del \\\\srv\\share\\x', 'del ..\\..\\notes.txt', 'rm ../outside.txt']) {
    assert.deepEqual(TurnDiffHooks.classifyShell(command), { kind: 'mutate' }, command);
  }

  // 基线侧第二道闸：写类工具的参数路径越界时同样不读盘（不登记基线、不 invalidate）。
  const tracker = new RecordingTracker();
  const workspace = workspaces.create('diff-escape');
  const hooks = hooksOf(tracker, workspace);
  await hooks.pre?.(contextOf('write_file', { path: '../evil.txt', content: 'x' }));
  assert.equal(tracker.recorded.length, 0, '越界路径不得读入基线');
});
