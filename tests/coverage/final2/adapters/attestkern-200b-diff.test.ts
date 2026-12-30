/**
 * cov-200b / diff 残余缺口：write_file 的 content 缺省与删除命令的引号 token 化。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { TurnDiffTrackerPort } from '../../../../src/contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolHookContext } from '../../../../src/contracts/ports/tool/toolHook/toolHookContext.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import { TurnDiffHooks } from '../../../../src/kernel/adapters/diff/turnDiffHooks.ts';

class RecordingTracker implements TurnDiffTrackerPort {
  public invalidated = false;
  public readonly writes: { sessionId: string; path: string; after: string }[] = [];

  public hasBaseline(): boolean {
    return false;
  }

  public recordBaseline(): void {}

  public noteWrite(sessionId: string, path: string, after: string): void {
    this.writes.push({ sessionId, path, after });
  }

  public invalidate(): void {
    this.invalidated = true;
  }

  public changedCount(): number {
    return this.writes.length;
  }

  public getUnifiedDiff(): string | undefined {
    return undefined;
  }

  public reset(): void {
    this.writes.length = 0;
  }
}

const contextOf = (toolName: string, args?: Record<string, unknown>): ToolHookContext =>
  args === undefined
    ? { sessionId: 's', toolName, target: '' }
    : { sessionId: 's', toolName, target: '', args };

const resultOf = (ok: boolean): ToolResult => ({ callId: 'call-1', ok });

test('TurnDiffHooks：write_file 缺 content 时拒绝将未知写入当作空文件', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-200b-diff-'));
  try {
    const tracker = new RecordingTracker();
    const hooks = new TurnDiffHooks(tracker, directory).hooks();
    await hooks.post?.(contextOf(TOOL_NAMES.writeFile, { path: 'a.ts' }), resultOf(true));
    assert.deepEqual(tracker.writes, []);
    assert.equal(tracker.invalidated, true);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('TurnDiffHooks.classifyShell：带引号/空白 token 的删除目标解析', () => {
  assert.deepEqual(TurnDiffHooks.classifyShell('del "a b.txt"'), {
    kind: 'delete',
    path: 'a b.txt',
  });
  assert.deepEqual(TurnDiffHooks.classifyShell('rm  x.txt'), { kind: 'delete', path: 'x.txt' });
});
