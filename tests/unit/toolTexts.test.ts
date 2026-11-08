/**
 * 单元测试：工具描述文案目录与工具名枚举一一对应。
 *
 * 工具名是 `TOOL_NAMES` 的单一枚举；描述文案必须对每个值都有条目——
 * 缺一条就会在构造工具定义时 fail-closed，而不是把空描述静默送进模型。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { ToolTexts } from '../../src/kernel/util/toolTexts.ts';

test('tool-texts: 每个 TOOL_NAMES 值都有非空描述', () => {
  const names = [...new Set(Object.values(TOOL_NAMES))];
  const missing: string[] = [];
  for (const name of names) {
    try {
      const text = ToolTexts.description(name);
      if (text.trim() === '') missing.push(name);
    } catch {
      missing.push(name);
    }
  }
  assert.deepEqual(missing, [], `以下工具缺少描述文案：${missing.join(', ')}`);
});
