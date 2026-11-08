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

test('tool-texts: 参数级字段说明可按键路径读取', () => {
  assert.ok(ToolTexts.parameter('read_file', 'path').includes('路径'));
  assert.ok(ToolTexts.parameter('write_file', 'content').length > 0);
  assert.throws(() => ToolTexts.parameter('read_file', 'not-a-real-param'));
});

test('tool-texts: 带默认值/上限的参数说明按模板渲染', () => {
  assert.equal(
    ToolTexts.parameter('read_file', 'limit', { default: '2000', max: '10000' }),
    '最多读取多少行（默认 2000，上限 10000）',
  );
  assert.equal(
    ToolTexts.parameter('glob', 'max_results', { default: '100', max: '1000' }),
    '返回上限（默认 100，硬上界 1000）',
  );
});
