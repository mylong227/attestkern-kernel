/** 用独立的文案目录验证描述表与参数表的形状守卫。 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { bootstrapTexts } from '../../../../src/kernel/util/bootstrapTexts.ts';
import { TextCatalog } from '../../../../src/kernel/util/textCatalog.ts';
import { ToolDefinitionTexts } from '../../../../src/kernel/util/toolDefinitionTexts.ts';

test('toolTexts：描述表形状不符 ⇒ fail-closed 抛错（不静默返回空描述）', () => {
  const texts = new ToolDefinitionTexts(new TextCatalog({ json: () => ['不是记录'] }), bootstrapTexts);
  assert.throws(() => texts.description('read_file'), /toolTexts|形状|shape/u);
});

test('toolTexts：参数表形状不符 ⇒ fail-closed 抛错', () => {
  const catalog = new TextCatalog({
    json: (name) => name === 'tool-texts' ? { read_file: '读取文件' } : ['不是记录'],
  });
  const texts = new ToolDefinitionTexts(catalog, bootstrapTexts);
  assert.equal(texts.description('read_file'), '读取文件');
  assert.throws(() => texts.parameter('read_file', 'path'), /toolTexts|形状|shape/u);
});

test('toolTexts：合法表 ⇒ 描述与参数占位符替换都可用；缺键仍抛错', () => {
  const json = vi.fn((name: string) =>
    name === 'tool-texts' ? { read_file: '读取文件' } : { 'read_file.path': '路径' });
  const texts = new ToolDefinitionTexts(new TextCatalog({ json }), bootstrapTexts);
  assert.equal(texts.description('read_file'), '读取文件');
  assert.equal(texts.parameter('read_file', 'path'), '路径');
  assert.throws(() => texts.description('missing_tool'), /missing_tool/u);
  assert.throws(() => texts.parameter('read_file', 'missing_param'), /read_file\.missing_param/u);
  assert.equal(json.mock.calls.length, 2);
});
