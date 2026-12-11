/**
 * ToolIndex 参数名检索与 limit 语义判据（2026-11-08 审计 P3）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { ToolIndex } from '../../src/kernel/search/toolIndex.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';

const browserScreenshot: ToolDefinition = {
  name: 'browser_screenshot',
  description: '对当前页面截图并保存',
  parameters: {
    type: 'object',
    properties: {
      output_path: { type: 'string', description: '截图保存路径' },
      full_page: { type: 'boolean' },
    },
    required: ['output_path'],
  },
};

const otherTool: ToolDefinition = {
  name: 'read_file',
  description: '读取工作区文件',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: '文件路径' } },
    required: ['path'],
  },
};

const index = new ToolIndex([browserScreenshot, otherTool]);

describe('ToolIndex：参数名可检索（2026-11-08 审计 P3）', () => {
  test('搜索 output_path 命中 browser_screenshot', () => {
    const hits = index.search('output_path', 5);
    const first = hits[0];
    assert.ok(first !== undefined, '参数名必须能检索到对应工具');
    assert.equal(first.name, 'browser_screenshot');
  });

  test('下划线空格化形式同样可检索', () => {
    const hits = index.search('output path', 5);
    assert.equal(hits[0]?.name, 'browser_screenshot');
  });

  test('limit <= 0 明确返回空数组（不再被强改为 1）', () => {
    assert.deepEqual(index.search('截图', 0), []);
    assert.deepEqual(index.search('截图', -3), []);
  });
});
