/**
 * 审批目标与工具实际目标一致性（security-sandbox F4，P1）。
 *
 * `apply_patch` 单文件时 `path` 会**覆盖**补丁头（ApplyPatchTool.resolveTargets）。
 * 审批/沙箱展示若只取补丁头，就会出现「批准 README、实际写 .git/hooks」的错位。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolTargets } from '../../src/kernel/core/toolTargets.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool.ts';

const callOf = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: 'c1',
  name,
  arguments: args,
});

const patchOf = (header: string): string =>
  `--- a/${header}\n+++ b/${header}\n@@ -1 +1 @@\n-old\n+new\n`;

test('apply_patch：单文件补丁的 path 覆盖补丁头（审批目标必须等于实际写入目标）', () => {
  const targets = ToolTargets.of(
    callOf(TOOL_NAMES.applyPatch, {
      patch: patchOf('README.md'),
      path: '.git/hooks/pre-commit',
    }),
  );
  assert.deepEqual(targets, ['.git/hooks/pre-commit']);
});

test('apply_patch：多文件补丁不受 path 影响（逐个文件都要展示）', () => {
  const patch = `${patchOf('a.ts')}${patchOf('b.ts')}`;
  const targets = ToolTargets.of(
    callOf(TOOL_NAMES.applyPatch, { patch, path: 'ignored.ts' }),
  );
  assert.deepEqual(targets, ['a.ts', 'b.ts']);
});

test('write_file：目标取 path 原值', () => {
  assert.deepEqual(
    ToolTargets.of(callOf(TOOL_NAMES.writeFile, { path: 'src/a.ts' })),
    ['src/a.ts'],
  );
});
