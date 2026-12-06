/**
 * 堆栈帧定位：Windows 盘符绝对路径（2026-12-05 CR P2）。
 *
 * 旧正则的路径类一律排除 `:`，于是 `C:\repo\a.ts:12` 只能匹配到 `C`，
 * Windows 栈帧会静默丢失位置候选。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { StackFrameParser } from '../../src/kernel/adapters/tool/verify/stackFrameParser.ts';

test('Windows 反斜杠绝对路径：at C:\\repo\\a.ts:12:5（输出统一为正斜杠）', () => {
  const found = StackFrameParser.locate('    at C:\\repo\\a.ts:12:5\n    at C:\\repo\\b.ts:7');
  assert.deepEqual(found, ['C:/repo/a.ts:12', 'C:/repo/b.ts:7']);
});

test('Windows 正斜杠绝对路径与函数名前缀', () => {
  const found = StackFrameParser.locate('    at fn (C:/repo/src/a.ts:3:1)');
  assert.deepEqual(found, ['C:/repo/src/a.ts:3']);
});
