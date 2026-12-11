/**
 * 端到端判据（2026-12-11）：`toolCache` 开启时，**真实写工具**必须推进读缓存失效锚点。
 *
 * 复现的真实缺陷：`read_file → shell 覆写 → read_file` 在 `toolCache.enabled=true` 下
 * 第二次读到旧值——`CachedToolPort` 只认 `WorkspaceFileCoordinator.generation`，
 * 而 shell 不经过写租约（`withWrite`/`withWriteMany`），代次从不推进。
 *
 * 这里不用替身：真实 `ShellTool`（真实 spawn shell）、真实 `WorkspaceFileCoordinator`、
 * 真实 `CachedToolPort`（白名单读族默认包含 `read_file`）。apply_patch 走 `withWriteMany`
 * 本就会推进代次，一并作为对照判据（证明两条失效路径同锚点）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { CachedToolPort } from '../../src/kernel/adapters/tool/cachedToolPort.ts';
import { ApplyPatchTool } from '../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { ShellTool } from '../../src/kernel/adapters/tool/shell/shellTool.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

const dirs: string[] = [];

afterEach(async () => {
  const roots = dirs.splice(0, dirs.length);
  for (const dir of roots) WorkspaceFileCoordinator.forget(dir);
  await Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true })));
});

/** 建临时工作区（收尾统一 forget + 删除）。 */
const workspaceOf = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-cache-shell-'));
  dirs.push(dir);
  return dir;
};

const call = (name: string, args: Record<string, unknown>, id: string): ToolCall =>
  ({ id, name, arguments: args }) as ToolCall;

/**
 * 工作区工具端口：`read_file` 真读盘、`shell` 交给真实 `ShellTool`、
 * `apply_patch` 交给真实 `ApplyPatchTool`。其余工具名视为错误（判据不静默吞）。
 */
class WorkspaceTools implements ToolPort {
  public readonly name = 'workspace-tools';
  /** 真实读盘次数（缓存命中不会递增）。 */
  public reads = 0;

  private readonly shell: ShellTool;
  private readonly patcher: ApplyPatchTool;

  public constructor(private readonly workspaceRoot: string) {
    this.shell = new ShellTool();
    this.patcher = new ApplyPatchTool(workspaceRoot, WorkspaceFileCoordinator.of(workspaceRoot).ledger);
  }

  public list(): readonly never[] {
    return [];
  }

  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    if (call.name === 'shell') {
      return this.shell.handle(call, context);
    }
    if (call.name === 'apply_patch') {
      return this.patcher.handle(call, context);
    }
    if (call.name === 'read_file') {
      return this.read(call);
    }
    return { callId: call.id, ok: false, error: `unexpected tool: ${call.name}` };
  }

  /** 真读盘（不格式化，判据只关心内容是否陈旧）。 */
  private async read(call: ToolCall): Promise<ToolResult> {
    this.reads += 1;
    const path = String(call.arguments['path'] ?? '');
    try {
      return { callId: call.id, ok: true, output: await readFile(join(this.workspaceRoot, path), 'utf8') };
    } catch (error) {
      return { callId: call.id, ok: false, error: String(error) };
    }
  }
}

test('端到端：read_file → 真实 shell 覆写 → read_file 必须读到新值（缓存失效）', async () => {
  const root = await workspaceOf();
  await writeFile(join(root, 'a.txt'), 'v1\n', 'utf8');
  const coordinator = WorkspaceFileCoordinator.of(root);
  const inner = new WorkspaceTools(root);
  const cache = new CachedToolPort(inner, () => coordinator.generation);
  const context: ToolContext = { sessionId: 'sess-shell-cache', workspaceRoot: root };

  const first = await cache.execute(call('read_file', { path: 'a.txt' }, 'read-1'), context);
  assert.equal(first.ok, true);
  assert.equal(first.output, 'v1\n');
  const generationBefore = coordinator.generation;

  const written = await cache.execute(
    call('shell', { command: 'echo v2>a.txt' }, 'shell-1'),
    context,
  );
  assert.equal(written.ok, true, `真实 shell 命令必须成功：${String(written.error)}`);
  assert.ok(
    coordinator.generation > generationBefore,
    '真实 shell 执行后必须推进读缓存失效锚点（否则下一次读命中旧值）',
  );

  const reread = await cache.execute(call('read_file', { path: 'a.txt' }, 'read-2'), context);
  assert.equal(reread.ok, true);
  assert.equal(reread.output?.trim(), 'v2', '缓存必须已失效：第二次读要看到 shell 写入的新值');
  assert.equal(inner.reads, 2, '失效后 read_file 必须重新读盘（而不是命中缓存）');
  assert.ok(cache.stats().invalidations >= 1);
});

test('对照：apply_patch 走写租约，同样推进同一代次锚点（读缓存随之失效）', async () => {
  const root = await workspaceOf();
  await writeFile(join(root, 'b.txt'), 'v1\n', 'utf8');
  const coordinator = WorkspaceFileCoordinator.of(root);
  const inner = new WorkspaceTools(root);
  const cache = new CachedToolPort(inner, () => coordinator.generation);
  const context: ToolContext = { sessionId: 'sess-patch-cache', workspaceRoot: root };

  const first = await cache.execute(call('read_file', { path: 'b.txt' }, 'read-1'), context);
  assert.equal(first.output, 'v1\n');
  const generationBefore = coordinator.generation;

  const patch = '--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-v1\n+v3\n';
  const applied = await cache.execute(call('apply_patch', { patch, path: 'b.txt' }, 'patch-1'), context);
  assert.equal(applied.ok, true, `补丁必须应用成功：${String(applied.error)}`);
  assert.ok(coordinator.generation > generationBefore, '写租约成功提交必须推进代次');

  const reread = await cache.execute(call('read_file', { path: 'b.txt' }, 'read-2'), context);
  assert.equal(reread.output?.trim(), 'v3');
  assert.equal(inner.reads, 2);
});
