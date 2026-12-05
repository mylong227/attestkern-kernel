/**
 * 覆盖率补测：`McpContentBlocks`（远端内容块归一化）。
 *
 * 断言口径：文本原样；图/音/资源链接/内嵌资源给出含 MIME/URI 的可读转述并保留原始块；
 * 未建模形状给 JSON 摘要（不返回空串）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpContentBlocks } from '../../../../src/protocols/mcp/mcpContentBlocks.ts';

test('文本块原样保留（含空串）', () => {
  assert.deepEqual(McpContentBlocks.normalize({ type: 'text', text: 'hello' }), {
    type: 'text',
    text: 'hello',
  });
  assert.deepEqual(McpContentBlocks.normalize({ type: 'text' }), { type: 'text', text: '' });
  assert.deepEqual(McpContentBlocks.normalize({ type: 'other', text: 't' }), {
    type: 'text',
    text: 't',
  });
  assert.deepEqual(McpContentBlocks.normalize({ type: 'text', text: 9 }), {
    type: 'text',
    text: '',
  });
});

test('图片 / 音频：转述 MIME + 估算字节并保留原块', () => {
  const image = McpContentBlocks.normalize({
    type: 'image',
    mimeType: 'image/png',
    data: 'abcd',
  });
  assert.equal(image.type, 'image');
  assert.equal(image.text, '[图片：image/png，3 字节 base64（本仓工具结果通道只承载文本，原始块已保留）]');
  assert.equal((image.raw as Record<string, unknown>)['type'], 'image');

  const audioNoData = McpContentBlocks.normalize({ type: 'audio', mimeType: 'audio/wav' });
  assert.equal(audioNoData.type, 'audio');
  assert.match(audioNoData.text ?? '', /音频：audio\/wav，无内联数据/u);

  const unknownMime = McpContentBlocks.normalize({ type: 'image', data: 'xxxx' });
  assert.match(unknownMime.text ?? '', /未知类型，3 字节 base64/u);
});

test('resource_link：带名称与 URI / 缺省 URI', () => {
  const named = McpContentBlocks.normalize({
    type: 'resource_link',
    uri: 'https://res.test/a',
    name: 'A',
  });
  assert.equal(named.type, 'resource_link');
  assert.equal(named.text, '[资源链接：A https://res.test/a]');
  assert.deepEqual(named.raw, { type: 'resource_link', uri: 'https://res.test/a', name: 'A' });

  const anonymous = McpContentBlocks.normalize({ type: 'resource_link' });
  assert.equal(anonymous.text, '[资源链接：(无 URI)]');
});

test('内嵌资源：取内层 uri / 缺省文案', () => {
  const embedded = McpContentBlocks.normalize({
    type: 'resource',
    resource: { uri: 'file:///tmp/a.txt' },
  });
  assert.equal(embedded.type, 'resource');
  assert.equal(embedded.text, '[内嵌资源：file:///tmp/a.txt]');

  const anonymous = McpContentBlocks.normalize({ type: 'resource', resource: {} });
  assert.equal(anonymous.text, '[内嵌资源：(内嵌资源)]');
  assert.equal(McpContentBlocks.normalize({ type: 'resource' }).text, '[内嵌资源：(内嵌资源)]');
});

test('未建模形状：JSON 摘要（截断 200 字符）+ 类型后缀', () => {
  const unknown = McpContentBlocks.normalize({ type: 'video', fps: 30 });
  assert.equal(unknown.type, 'unknown');
  assert.equal(unknown.text, '[未建模内容块（video）：{"type":"video","fps":30}]');
  assert.deepEqual(unknown.raw, { type: 'video', fps: 30 });

  const typeless = McpContentBlocks.normalize({ foo: 'bar' });
  assert.equal(typeless.text, '[未建模内容块：{"foo":"bar"}]');

  const long = McpContentBlocks.normalize({ type: 'blob', data: 'x'.repeat(400) });
  assert.equal((long.text ?? '').length, '[未建模内容块（blob）：'.length + 200 + 1);
});

test('未建模形状：JSON.stringify 抛错时回落到 String(entry)', () => {
  const circular: Record<string, unknown> = { type: 'weird' };
  circular['self'] = circular;
  const normalized = McpContentBlocks.normalize(circular);
  assert.equal(normalized.type, 'unknown');
  assert.equal(normalized.text, '[未建模内容块（weird）：[object Object]]');
});

test('原始值输入：type 缺失走 JSON 摘要', () => {
  assert.equal(McpContentBlocks.normalize(42).text, '[未建模内容块：42]');
  // JSON.stringify(symbol) 返回 undefined ⇒ 走 `?? String(entry)` 回落。
  assert.equal(McpContentBlocks.normalize(Symbol('x')).text, '[未建模内容块：Symbol(x)]');
});

test('normalizeAll：非数组视为空，数组逐项归一', () => {
  assert.deepEqual(McpContentBlocks.normalizeAll('nope'), []);
  assert.deepEqual(McpContentBlocks.normalizeAll(undefined), []);
  const list = McpContentBlocks.normalizeAll([{ type: 'text', text: 'a' }, { type: 'image', data: 'abcd' }]);
  assert.equal(list.length, 2);
  assert.equal(list[0]?.type, 'text');
  assert.equal(list[1]?.type, 'image');
});
