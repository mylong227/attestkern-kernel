/**
 * 审批目标与工具实际目标一致性（security-sandbox F4，P1）。
 *
 * 2026-12-11 CR 扩为「参数名不得抢占目标」：目标键来自工具声明
 * （`TOOL_TARGET_ARGUMENTS`），补丁头解析与写盘侧共用 `UnifiedDiffTargets`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolTargets } from '../../src/kernel/core/toolTargets.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';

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

test('CR P1-1：无关参数键不得抢占工具目标（write_file 带 command 欺骗）', () => {
  assert.deepEqual(
    ToolTargets.of(
      callOf(TOOL_NAMES.writeFile, { command: 'README.md', path: '.git/hooks/pre-commit' }),
    ),
    ['.git/hooks/pre-commit'],
  );
  assert.deepEqual(
    ToolTargets.of(callOf(TOOL_NAMES.shell, { path: 'decoy.ts', command: 'rm -rf /' })),
    ['rm -rf /'],
  );
  assert.deepEqual(
    ToolTargets.of(callOf(TOOL_NAMES.webFetch, { path: 'decoy.ts', url: 'https://example.com' })),
    ['https://example.com'],
  );
});

test('CR P1-1：补丁双头 + 显式 path 时，审批目标与写盘目标一致（不再只看 --- 侧）', () => {
  const patch = '--- a/old.txt\n+++ b/new.txt\n@@ -1 +1 @@\n-a\n+b\n';
  // 写盘侧：parseFiles 只产出 new.txt（单文件）⇒ path 覆盖 ⇒ 真正目标是显式 path。
  assert.deepEqual(
    ToolTargets.of(callOf(TOOL_NAMES.applyPatch, { patch, path: '.git/hooks/pre-commit' })),
    ['.git/hooks/pre-commit'],
  );
});

test('CR P1-1：memory 的操作名（command）不得当作目标，目标取 path', () => {
  assert.deepEqual(
    ToolTargets.of(callOf(TOOL_NAMES.memoryDirectory, { command: 'view', path: '/memories/a' })),
    ['/memories/a'],
  );
});

test('CR P1-1：表外工具退回候选并集（全部展示，而不是按名字猜一个）', () => {
  assert.deepEqual(
    ToolTargets.of(callOf('third_party_tool', { path: 'a.ts', command: 'b' })),
    ['a.ts', 'b'],
  );
});
